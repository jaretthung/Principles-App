import os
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


@pytest.fixture(scope="session")
def day_results(panel, plants):
    from mca.pipeline import run_day

    days = [plants.chip_crash, plants.stock_bond_break, plants.volume_spike, *plants.quiet]
    return {d: run_day(panel, d) for d in days}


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
