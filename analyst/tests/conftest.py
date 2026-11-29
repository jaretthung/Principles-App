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
