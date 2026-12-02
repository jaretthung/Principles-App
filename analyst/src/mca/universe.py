"""The starting universe: about 150 instruments, edited freely.

Each entry is (ticker, name, asset_class, stands_for). Tickers are the
EODHD symbol without the exchange suffix; `eodhd_symbol()` adds it.
ETFs stand in for indices because index levels are licensed and ETF
prices are in the ordinary stock feed.
"""

from __future__ import annotations

from dataclasses import dataclass


@dataclass(frozen=True)
class Instrument:
    ticker: str
    name: str
    asset_class: str  # equity_index | sector | international | rates | credit | commodity | fx | volatility | crypto | stock
    #                   | industry (INDUSTRY_FUNDS: stored for the industries board only, never in the pack)
    stands_for: str = ""
    exchange: str = "US"

    @property
    def eodhd_symbol(self) -> str:
        return f"{self.ticker}.{self.exchange}"


BROAD_INDICES = [
    Instrument("SPY", "SPDR S&P 500 ETF", "equity_index", "S&P 500"),
    Instrument("QQQ", "Invesco QQQ", "equity_index", "Nasdaq-100"),
    Instrument("IWM", "iShares Russell 2000", "equity_index", "Russell 2000 small caps"),
    Instrument("DIA", "SPDR Dow Jones Industrial Average", "equity_index", "Dow Jones Industrial Average"),
    Instrument("RSP", "Invesco S&P 500 Equal Weight", "equity_index", "S&P 500 equal weight"),
]

# The 11 GICS sector funds. Keys are the GICS sector names used by the
# S&P 500 member list, so the sector lookup table maps straight onto them.
SECTOR_FUNDS = {
    "Communication Services": Instrument("XLC", "Communication Services Select Sector", "sector", "Communication Services"),
    "Consumer Discretionary": Instrument("XLY", "Consumer Discretionary Select Sector", "sector", "Consumer Discretionary"),
    "Consumer Staples": Instrument("XLP", "Consumer Staples Select Sector", "sector", "Consumer Staples"),
    "Energy": Instrument("XLE", "Energy Select Sector", "sector", "Energy"),
    "Financials": Instrument("XLF", "Financial Select Sector", "sector", "Financials"),
    "Health Care": Instrument("XLV", "Health Care Select Sector", "sector", "Health Care"),
    "Industrials": Instrument("XLI", "Industrial Select Sector", "sector", "Industrials"),
    "Information Technology": Instrument("XLK", "Technology Select Sector", "sector", "Information Technology"),
    "Materials": Instrument("XLB", "Materials Select Sector", "sector", "Materials"),
    "Real Estate": Instrument("XLRE", "Real Estate Select Sector", "sector", "Real Estate"),
    "Utilities": Instrument("XLU", "Utilities Select Sector", "sector", "Utilities"),
}

INTERNATIONAL = [
    Instrument("EFA", "iShares MSCI EAFE", "international", "Developed markets ex-US"),
    Instrument("EEM", "iShares MSCI Emerging Markets", "international", "Emerging markets"),
    Instrument("FXI", "iShares China Large-Cap", "international", "China large caps"),
    Instrument("EWJ", "iShares MSCI Japan", "international", "Japan"),
]

RATES_CREDIT = [
    Instrument("TLT", "iShares 20+ Year Treasury Bond", "rates", "Long Treasuries"),
    Instrument("IEF", "iShares 7-10 Year Treasury Bond", "rates", "Intermediate Treasuries"),
    Instrument("SHY", "iShares 1-3 Year Treasury Bond", "rates", "Short Treasuries"),
    Instrument("TIP", "iShares TIPS Bond", "rates", "Inflation-protected Treasuries"),
    Instrument("LQD", "iShares Investment Grade Corporate Bond", "credit", "Investment-grade credit"),
    Instrument("HYG", "iShares High Yield Corporate Bond", "credit", "High-yield credit"),
]

COMMODITIES = [
    Instrument("USO", "United States Oil Fund", "commodity", "Crude oil"),
    Instrument("GLD", "SPDR Gold Shares", "commodity", "Gold"),
    Instrument("SLV", "iShares Silver Trust", "commodity", "Silver"),
    Instrument("CPER", "United States Copper Index Fund", "commodity", "Copper"),
    Instrument("UNG", "United States Natural Gas Fund", "commodity", "Natural gas"),
    Instrument("DBA", "Invesco DB Agriculture Fund", "commodity", "Agriculture"),
]

CURRENCIES = [
    Instrument("UUP", "Invesco DB US Dollar Index Bullish", "fx", "US dollar index"),
    Instrument("EURUSD", "Euro / US dollar", "fx", "EUR/USD", exchange="FOREX"),
    Instrument("USDJPY", "US dollar / Japanese yen", "fx", "USD/JPY", exchange="FOREX"),
    Instrument("USDCNH", "US dollar / offshore yuan", "fx", "USD/CNH", exchange="FOREX"),
]

VOLATILITY = [
    Instrument("VIX", "CBOE Volatility Index", "volatility", "Expected S&P 500 volatility", exchange="INDX"),
]

CRYPTO = [
    Instrument("BTC-USD", "Bitcoin", "crypto", "Bitcoin", exchange="CC"),
]

# Fifty largest US stocks by market value (edit as the list drifts).
LARGEST_50 = [
    "AAPL", "MSFT", "NVDA", "GOOGL", "AMZN", "META", "AVGO", "BRK-B", "TSLA", "LLY",
    "JPM", "V", "WMT", "ORCL", "XOM", "MA", "UNH", "COST", "NFLX", "PG",
    "JNJ", "HD", "ABBV", "BAC", "KO", "CRM", "PLTR", "CVX", "AMD", "TMUS",
    "PM", "MRK", "CSCO", "WFC", "IBM", "ABT", "GE", "LIN", "MCD", "PEP",
    "ACN", "INTU", "NOW", "TMO", "DIS", "AXP", "MS", "GS", "ISRG", "QCOM",
]

WATCHLIST = ["AVAV", "REAL", "IONQ", "KTOS", "SOXX"]

# Chip, AI and large-tech names that get the most depth, and their benchmarks.
FOCUS_GROUP = [
    "NVDA", "AMD", "AVGO", "TSM", "ASML", "MU", "INTC", "QCOM", "AMAT", "LRCX", "KLAC",
    "MRVL", "ARM", "TXN", "SMCI", "MSFT", "GOOGL", "META", "AMZN", "AAPL", "ORCL", "PLTR",
]
FOCUS_BENCHMARKS = ["SOXX", "SMH", "XLK", "IGV"]

# Which fund each focus stock is measured against first when asking
# "did it go its own way?". Everything else falls back to its sector fund.
FOCUS_DRIVER = {t: "SOXX" for t in [
    "NVDA", "AMD", "AVGO", "TSM", "ASML", "MU", "INTC", "QCOM", "AMAT", "LRCX", "KLAC", "MRVL", "ARM", "TXN", "SMCI",
]}
FOCUS_DRIVER.update({t: "IGV" for t in ["MSFT", "ORCL", "PLTR"]})
FOCUS_DRIVER.update({t: "XLK" for t in ["GOOGL", "META", "AMZN", "AAPL"]})


def _stock(t: str) -> Instrument:
    return Instrument(t, t, "stock")


def build_universe() -> list[Instrument]:
    """The full starting universe, de-duplicated, in a stable order."""
    items: list[Instrument] = []
    items += BROAD_INDICES
    items += list(SECTOR_FUNDS.values())
    items += INTERNATIONAL + RATES_CREDIT + COMMODITIES + CURRENCIES + VOLATILITY + CRYPTO
    items += [
        Instrument("SOXX", "iShares Semiconductor ETF", "sector", "Semiconductors"),
        Instrument("SMH", "VanEck Semiconductor ETF", "sector", "Semiconductors"),
        Instrument("IGV", "iShares Expanded Tech-Software ETF", "sector", "Software"),
    ]
    for t in LARGEST_50 + FOCUS_GROUP + WATCHLIST:
        items.append(_stock(t))
    seen: set[str] = set()
    out: list[Instrument] = []
    for inst in items:
        if inst.ticker not in seen:
            seen.add(inst.ticker)
            out.append(inst)
    return out


UNIVERSE = build_universe()
BY_TICKER = {i.ticker: i for i in UNIVERSE}

# Industry funds for the industries & commodities board (schema/library_and_sectors.md, B.1). They are not in
# UNIVERSE: their closes are stored (the nightly bulk file carries every US name) and read only by the board.
# store.load_panel leaves them out unless asked (`industry=True`), and the daily save does not count a missing
# close against completeness, so they never reach a check, a card, the brief or its request body (the reviewer's A).
INDUSTRY = "industry"
INDUSTRY_FUNDS = [
    Instrument("KRE", "SPDR S&P Regional Banking ETF", INDUSTRY, "Regional banks"),
    Instrument("KBE", "SPDR S&P Bank ETF", INDUSTRY, "Banks"),
    Instrument("XHB", "SPDR S&P Homebuilders ETF", INDUSTRY, "Homebuilders and building products"),
    Instrument("ITB", "iShares U.S. Home Construction ETF", INDUSTRY, "Home construction"),
    Instrument("XBI", "SPDR S&P Biotech ETF", INDUSTRY, "Biotech"),
    Instrument("XOP", "SPDR S&P Oil & Gas Exploration & Production ETF", INDUSTRY, "Oil and gas producers"),
    Instrument("OIH", "VanEck Oil Services ETF", INDUSTRY, "Oil services"),
    Instrument("XME", "SPDR S&P Metals & Mining ETF", INDUSTRY, "Metals and mining"),
    Instrument("IYT", "iShares U.S. Transportation ETF", INDUSTRY, "Transports"),
    Instrument("XRT", "SPDR S&P Retail ETF", INDUSTRY, "Retailers"),
    Instrument("ITA", "iShares U.S. Aerospace & Defense ETF", INDUSTRY, "Aerospace and defense"),
    Instrument("GDX", "VanEck Gold Miners ETF", INDUSTRY, "Gold miners"),
    Instrument("URA", "Global X Uranium ETF", INDUSTRY, "Uranium"),
    Instrument("TAN", "Invesco Solar ETF", INDUSTRY, "Solar"),
    Instrument("HACK", "Amplify Cybersecurity ETF", INDUSTRY, "Cybersecurity"),
    Instrument("JETS", "U.S. Global Jets ETF", INDUSTRY, "Airlines"),
]
INDUSTRY_BY_TICKER = {i.ticker: i for i in INDUSTRY_FUNDS}
assert not set(INDUSTRY_BY_TICKER) & {i.ticker for i in UNIVERSE}


# Pairs whose usual relationship is worth watching every day
# ("broken relationship" check). Stocks and bonds is the classic case.
WATCHED_PAIRS = [
    ("SPY", "TLT"), ("SPY", "HYG"), ("SPY", "GLD"), ("SPY", "UUP"), ("SPY", "EFA"),
    ("QQQ", "SOXX"), ("SOXX", "SMH"), ("XLK", "IGV"), ("TLT", "GLD"), ("HYG", "LQD"),
    ("USO", "XLE"), ("GLD", "UUP"), ("NVDA", "AMD"), ("TSM", "ASML"), ("IWM", "SPY"),
]

# GICS sectors for the named stocks, used until the S&P 500 lookup table is
# built (and for names outside the S&P 500, such as TSM, ASML and ARM).
KNOWN_SECTORS = {
    "Information Technology": [
        "AAPL", "MSFT", "NVDA", "AVGO", "ORCL", "CRM", "AMD", "CSCO", "IBM", "ACN", "INTU", "NOW", "QCOM",
        "PLTR", "MU", "INTC", "AMAT", "LRCX", "KLAC", "MRVL", "TXN", "SMCI", "ARM", "TSM", "ASML", "IONQ",
    ],
    "Communication Services": ["GOOGL", "META", "NFLX", "TMUS", "DIS"],
    "Consumer Discretionary": ["AMZN", "TSLA", "HD", "MCD", "REAL"],
    "Consumer Staples": ["WMT", "COST", "PG", "KO", "PM", "PEP"],
    "Health Care": ["LLY", "UNH", "JNJ", "ABBV", "MRK", "ABT", "TMO", "ISRG"],
    "Financials": ["BRK-B", "JPM", "V", "MA", "BAC", "WFC", "AXP", "MS", "GS"],
    "Energy": ["XOM", "CVX"],
    "Industrials": ["GE", "AVAV", "KTOS"],
    "Materials": ["LIN"],
}
SECTOR_OF = {t: s for s, ts in KNOWN_SECTORS.items() for t in ts}


def universe_meta():
    """Starting `meta` table for the Panel: one row per universe instrument."""
    import pandas as pd

    rows = []
    for i in UNIVERSE:
        rows.append({
            "ticker": i.ticker, "name": i.name, "asset_class": i.asset_class,
            "sector": SECTOR_OF.get(i.ticker) or (i.stands_for if i.asset_class == "sector" and i.ticker in
                                                  {f.ticker for f in SECTOR_FUNDS.values()} else None),
            "industry": None, "index_weight": None, "is_sp500": False, "in_universe": True,
        })
    return pd.DataFrame(rows).set_index("ticker")


def industry_meta():
    """`meta` rows for INDUSTRY_FUNDS, as stored in instruments: outside the universe and the S&P 500, so the
    daily save neither requires their close nor gives them 30 years on a corporate-action re-fetch."""
    import pandas as pd

    return pd.DataFrame([{"ticker": i.ticker, "name": i.name, "asset_class": i.asset_class, "sector": None,
                          "industry": None, "index_weight": None, "is_sp500": False, "in_universe": False}
                         for i in INDUSTRY_FUNDS]).set_index("ticker")
