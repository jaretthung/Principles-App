import fcntl
import os
import pickle
import uuid
from pathlib import Path

import pytest

from mca.synthetic import make_panel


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
