"""conftest.Remembered: the suite's memory of robust._rolling_med_scale's answers (tests only; production has none).

It is right only while that function depends on nothing but what the memory's key holds: its three arguments,
robust.MAD_TO_SD and numpy's nanmedian. If it is ever made to read anything else (a setting, a clock, another module
variable), the memory would hand out answers from before the change: put that thing in the key, or run with
MCA_TEST_MEMORY=0. The check of every CHECK_EVERY-th remembered answer is there to catch it.
"""

import os
import subprocess
import sys
from pathlib import Path

import numpy as np
import pytest
from conftest import CHECK_EVERY, Remembered, same_bits

from mca.stats import robust


@pytest.fixture()
def real():
    """The function itself, whether or not this run has the memory on."""
    f = robust._rolling_med_scale
    return f.real if isinstance(f, Remembered) else f


def series() -> dict[str, np.ndarray]:
    rng = np.random.default_rng(3)
    x = rng.standard_t(3, 700) * 0.01
    gaps = x.copy()
    gaps[rng.integers(0, 700, 60)] = np.nan
    return {"plain": x, "gaps": gaps, "ties": np.round(x, 2), "flat": np.full(700, 0.25), "short": x[:30],
            "all missing": np.full(300, np.nan), "one": x[:1], "every other value": x[::2]}


class Counting:
    """A stand-in for the function: counts its calls, and answers differently after `drift`."""

    def __init__(self):
        self.calls, self.drift = 0, 0.0

    def __call__(self, x, lookback, min_periods, side="abs"):
        self.calls += 1
        return np.array([1.0 + self.drift, np.nan]), np.array([2.0, np.nan])


def test_this_run_has_the_memory_unless_it_is_switched_off():
    on = os.environ.get("MCA_TEST_MEMORY") != "0"
    assert isinstance(robust._rolling_med_scale, Remembered) is on


def test_a_remembered_answer_is_the_functions_own_to_the_bit(real):
    m = Remembered(real)
    for name, x in series().items():
        for args in ((252, 60), (251, 60), (60, 20)):
            direct = real(x, *args)
            assert same_bits(m(x, *args), direct), (name, args, "first")
            assert same_bits(m(x, *args), direct), (name, args, "remembered")
    assert m.hits == 3 * len(series())


def test_same_bits_sees_one_bit_the_sign_of_zero_a_gap_and_a_length():
    a = np.array([1.0, 0.0, np.nan])
    assert same_bits((a,), (a.copy(),))
    for other in ([1.0 + 2.0 ** -52, 0.0, np.nan], [1.0, -0.0, np.nan], [1.0, 0.0, 0.0], [1.0, np.nan, 0.0],
                  [1.0, 0.0]):
        assert not same_bits((a,), (np.array(other),)), other
    assert not same_bits((a,), (a, a))


def test_an_array_changed_in_place_between_two_calls_gets_the_new_arrays_answer(real):
    m, x = Remembered(real), series()["plain"]
    before = m(x, 252, 60)
    x[5] = 9.0
    after = m(x, 252, 60)
    assert same_bits(after, real(x, 252, 60)) and not same_bits(after, before)


def test_writing_into_an_answer_never_changes_the_next_one(real):
    m, x = Remembered(real), series()["plain"]
    direct = real(x, 252, 60)
    for _ in range(2):   # the first answer, then a remembered one
        for a in m(x, 252, 60):
            a[:] = -1.0
    assert same_bits(m(x, 252, 60), direct)


def test_a_question_that_differs_in_anything_is_a_new_one(monkeypatch):
    f, x = Counting(), np.array([0.0, 1.0, 2.0, 3.0])
    m = Remembered(f)
    questions = [(x, 252, 60), (x, 251, 60), (x, 252, 61), (x, 60, 252), (x[:3], 252, 60),
                 (np.array([-0.0, 1.0, 2.0, 3.0]), 252, 60)]
    for q in questions * 2:
        m(*q)
    assert (f.calls, m.hits) == (len(questions), len(questions))
    m(x, min_periods=60, lookback=252)   # the first question, by name
    assert (f.calls, m.hits) == (len(questions), len(questions) + 1)
    for owner, name, value in ((robust, "MAD_TO_SD", 1.5), (np, "nanmedian", lambda *a, **k: 0.0)):
        n = f.calls
        with monkeypatch.context() as mp:   # what the function reads that is not an argument
            mp.setattr(owner, name, value)
            m(x, 252, 60)
        assert f.calls == n + 1, name


def test_a_question_the_memory_does_not_know_goes_straight_to_the_function():
    f, x = Counting(), np.array([0.0, 1.0, 2.0])
    m = Remembered(f)
    odd = [((x, 252, 60, "high"), {}), ((x, 252, 60), {"side": "high"}), (([0.0, 1.0], 252, 60), {}),
           ((np.array([1, 2]), 252, 60), {}), ((np.array([1.0, None]), 252, 60), {}),
           ((x.astype(np.float32), 252, 60), {}), ((x.view(">f8"), 252, 60), {}), ((x.reshape(1, 3), 252, 60), {}),
           ((np.ma.masked_array(x, [0, 1, 0]), 252, 60), {}), ((x, 252.0, 60), {}), ((x, 252, True), {})]
    for args, kwargs in odd * 2:
        m(*args, **kwargs)
    assert (f.calls, m.calls, m.hits, len(m.answers)) == (2 * len(odd), 2 * len(odd), 0, 0)
    with pytest.raises(TypeError):
        m(x, 252)


def test_every_so_many_remembered_answers_the_function_is_asked_too_and_a_difference_is_kept():
    f, x = Counting(), np.array([0.0, 1.0])
    m = Remembered(f)
    for _ in range(1 + 2 * CHECK_EVERY):
        m(x, 252, 60)
    assert (f.calls, m.hits, m.checks, m.wrong) == (3, 2 * CHECK_EVERY, 2, [])
    f.drift = 2.0 ** -52   # one bit, and nothing in the question says so
    for _ in range(CHECK_EVERY):
        m(x, 252, 60)
    assert (m.checks, m.wrong) == (3, [(252, 60, robust.MAD_TO_SD)])


INNER = """
import conftest
import numpy as np
from mca.stats import robust

def test_swallows():
    if conftest.MEMORY:
        real, drift = conftest.MEMORY.real, [0.0]
        conftest.MEMORY.real = lambda *a: tuple(v + drift[0] for v in real(*a))
        robust._rolling_med_scale(np.arange(300.0), 252, 60)
        drift[0] = 1.0
        for _ in range(conftest.CHECK_EVERY):
            try:
                robust._rolling_med_scale(np.arange(300.0), 252, 60)
            except Exception:
                pass
        conftest.MEMORY.real = real

def test_after():
    pass
"""


@pytest.mark.parametrize("workers", ["0", "2"])
@pytest.mark.parametrize("memory", ["1", "0"])
def test_a_difference_fails_the_test_it_happened_in_and_the_run_says_whether_the_memory_was_on(
        tmp_path, memory, workers):
    here = Path(__file__).parent
    (tmp_path / "conftest.py").write_text((here / "conftest.py").read_text())
    (tmp_path / "test_inner.py").write_text(INNER)
    env = {k: v for k, v in os.environ.items() if not k.startswith("PYTEST_")}
    env |= {"MCA_TEST_MEMORY": memory, "PYTHONPATH": str(here.parent / "src")}
    r = subprocess.run([sys.executable, "-m", "pytest", "-q", "-p", "no:cacheprovider", "-n", workers, "-c", os.devnull,
                        "--rootdir", str(tmp_path), str(tmp_path)],
                       env=env, capture_output=True, text=True, timeout=300, check=False)
    out = r.stdout + r.stderr
    if memory == "1":
        assert r.returncode == 1 and "1 failed, 1 passed" in out and "FAILED" in out and "test_swallows" in out, out
        line = f"on, {CHECK_EVERY + 1} calls, {CHECK_EVERY} answered from memory, 1 of those checked"
        assert f"rolling median memory: {line}" in out, out
    else:
        assert r.returncode == 0 and "2 passed" in out, out
        assert "rolling median memory: off (MCA_TEST_MEMORY=0)" in out, out
