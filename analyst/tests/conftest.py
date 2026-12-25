import fcntl
import hashlib
import inspect
import os
import pickle
import uuid
from pathlib import Path

import numpy as np
import pytest

from mca.stats import robust
from mca.synthetic import make_panel

CHECK_EVERY = 200   # every so many remembered answers, the function is asked too


def same_bits(one, other) -> bool:
    """Two answers equal to the bit in every array, a missing value equal to a missing value."""
    return len(one) == len(other) and all(
        a.dtype == b.dtype and a.shape == b.shape and np.array_equal(np.isnan(a), np.isnan(b))
        and a[~np.isnan(a)].tobytes() == b[~np.isnan(b)].tobytes() for a, b in zip(one, other))


class Remembered:
    """robust._rolling_med_scale with a memory. The suite rebuilds the same nights again and again and asked it the
    same question 93 times in 100, over a third of the suite's time (2026-12-25). Tests only: the nightly has none.

    A question is the values, the lookback and the minimum count, by position or by name, and the two things the
    function reads that are not arguments: robust.MAD_TO_SD and numpy's nanmedian. Only a plain one-dimensional
    float64 array is remembered; any other call goes straight to the function. Answers are handed out as copies.
    Every CHECK_EVERY-th remembered answer is worked out again too; a difference goes into `wrong`, which fails the
    test it happened in (pytest_runtest_call below): raised here, a step of the nightly that carries on after an
    error could swallow it. See test_remembered_medians.py for what would make this wrong."""

    def __init__(self, real):
        self.real, self.signature, self.answers, self.wrong = real, inspect.signature(real), {}, []
        self.calls = self.hits = self.checks = 0

    def key(self, args, kwargs):
        """The question, or None when it is not one to remember."""
        try:
            asked = self.signature.bind(*args, **kwargs).arguments
        except TypeError:   # not a call the function takes: it says so itself
            return None
        if set(asked) != {"x", "lookback", "min_periods"}:
            return None
        x, lookback, min_periods = asked["x"], asked["lookback"], asked["min_periods"]
        if type(x) is not np.ndarray or x.dtype != np.float64 or x.ndim != 1:
            return None
        if type(lookback) is not int or type(min_periods) is not int:
            return None
        return hashlib.sha256(x.tobytes()).digest(), lookback, min_periods, robust.MAD_TO_SD, np.nanmedian

    def __call__(self, *args, **kwargs):
        self.calls += 1
        if (key := self.key(args, kwargs)) is None:
            return self.real(*args, **kwargs)
        if key not in self.answers:
            self.answers[key] = self.real(*args, **kwargs)
        else:
            self.hits += 1
            if self.hits % CHECK_EVERY == 0:
                self.checks += 1
                if not same_bits(self.real(*args, **kwargs), self.answers[key]):
                    self.wrong.append(key[1:4])
        return tuple(a.copy() for a in self.answers[key])


# On for every run; MCA_TEST_MEMORY=0 runs the suite without it.
MEMORY = None if os.environ.get("MCA_TEST_MEMORY") == "0" else Remembered(robust._rolling_med_scale)
if MEMORY:
    robust._rolling_med_scale = MEMORY
counts = [0, 0, 0]


@pytest.hookimpl(wrapper=True)
def pytest_runtest_call(item):
    result = yield
    if MEMORY and MEMORY.wrong:
        wrong, MEMORY.wrong = MEMORY.wrong, []
        raise AssertionError(
            f"a remembered answer of robust._rolling_med_scale is not what the function gives now {wrong}: it depends "
            "on more than the memory knows (conftest.Remembered); MCA_TEST_MEMORY=0 runs the suite without it")
    return result


def pytest_sessionfinish(session):
    """This process's counts: a worker sends its own to the main process, which adds them up."""
    mine = [MEMORY.calls, MEMORY.hits, MEMORY.checks] if MEMORY else [0, 0, 0]
    if hasattr(session.config, "workeroutput"):
        session.config.workeroutput["remembered_medians"] = mine
    else:
        add_counts(mine)


@pytest.hookimpl(optionalhook=True)   # xdist's, so unknown where xdist is not loaded
def pytest_testnodedown(node, error):
    add_counts(getattr(node, "workeroutput", {}).get("remembered_medians", [0, 0, 0]))


def add_counts(more) -> None:
    counts[:] = [a + b for a, b in zip(counts, more)]


def pytest_terminal_summary(terminalreporter):
    line = "off (MCA_TEST_MEMORY=0)"
    if MEMORY:
        line = f"on, {counts[0]} calls, {counts[1]} answered from memory, {counts[2]} of those checked"
    terminalreporter.write_line(f"rolling median memory: {line}")


@pytest.fixture(scope="session")
def market():
    return make_panel()


@pytest.fixture(scope="session")
def panel(market):
    return market[0]


@pytest.fixture(scope="session")
def plants(market):
    return market[1]


def built_once(tmp_path_factory, name: str, build) -> bytes:
    """`build()`'s value, pickled, built once for the whole run: under xdist the first worker to ask builds it while
    the others wait on the lock, then read the file. The directory is this run's own (the workers' shared parent
    under xdist, else this session's basetemp), so nothing carries over from an earlier run. Callers unpickle their
    own copy, so no test sees another's changes."""
    root = tmp_path_factory.getbasetemp()
    if os.environ.get("PYTEST_XDIST_WORKER"):
        root = root.parent
    path = root / f"{name}.pickle"
    with open(root / f"{name}.lock", "w") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        if not path.exists():   # written beside it, then renamed: a worker killed mid-write leaves no half file
            (tmp := root / f"{name}.pickle.tmp").write_bytes(pickle.dumps(build(), protocol=pickle.HIGHEST_PROTOCOL))
            os.replace(tmp, path)
        return path.read_bytes()


@pytest.fixture(scope="session")
def day_results(panel, plants, tmp_path_factory):
    from mca.pipeline import run_day

    def build():
        days = [plants.chip_crash, plants.stock_bond_break, plants.volume_spike, *plants.quiet]
        return {d: run_day(panel, d) for d in days}

    return pickle.loads(built_once(tmp_path_factory, "day_results", build))


@pytest.fixture(scope="session")
def sample_packs_pickle(tmp_path_factory) -> bytes:
    """mca.brief.sample._packs() (plants, [(day, pack), ...]), the sample briefs' packs, pickled once per run."""
    from mca.brief.sample import _packs

    return built_once(tmp_path_factory, "sample_packs", _packs)


@pytest.fixture()
def sample_packs(sample_packs_pickle):
    """This test's own copy of mca.brief.sample._packs()."""
    return pickle.loads(sample_packs_pickle)


MIGRATIONS = sorted((Path(__file__).resolve().parents[2] / "supabase" / "migrations").glob("*.sql"))


@pytest.fixture()
def pg_url():
    base = os.environ.get("MCA_TEST_DATABASE_URL")
    if not base:
        pytest.skip("set MCA_TEST_DATABASE_URL to run the Postgres tests")
    import psycopg

    name = f"mca_test_{uuid.uuid4().hex[:8]}"
    with psycopg.connect(base, autocommit=True) as c:
        c.execute(f"create database {name}")
    url = psycopg.conninfo.make_conninfo(base, dbname=name)
    with psycopg.connect(url, autocommit=True) as c:
        c.execute((Path(__file__).parent / "supabase_shim.sql").read_text())
        for m in MIGRATIONS:
            c.execute(m.read_text())
    yield url
    with psycopg.connect(base, autocommit=True) as c:
        c.execute(f"drop database {name} with (force)")
