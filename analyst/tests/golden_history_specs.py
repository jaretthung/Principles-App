"""The specs and labels whose history_test.run() output is frozen in tests/golden/history_run.json.

The golden file was written by the engine before the library's extensions (2026-12-02); test_history_golden
proves run() still returns it byte for byte, so principles.in_sample and learn's scores cannot change.
Regenerate it only for a reviewed change to run()'s output: `PYTHONPATH=src python tests/golden_history_specs.py`.
"""

from __future__ import annotations

import json
from pathlib import Path

import pandas as pd

GOLDEN = Path(__file__).parent / "golden" / "history_run.json"

SPECS = [
    {"conditions": [{"series": "return:SPY", "op": "<", "value": -0.015}], "target": "SPY", "horizon": 5,
     "expect": "up", "min_gap": 1},
    {"conditions": [{"series": "macro_chg_bp:DGS10", "op": ">", "value": 8}], "target": "SOXX",
     "benchmark": "SPY", "horizon": 5, "expect": "under"},
    {"conditions": [{"series": "z:SPY", "op": "<=", "value": -2}], "target": "SPY", "horizon": 5, "expect": "up"},
    {"conditions": [{"series": "return_20d:USO", "op": ">=", "value": 0.10}], "target": "XLE", "benchmark": "SPY",
     "horizon": 20, "expect": "over"},
    {"conditions": [{"series": "feature:vix_level", "op": ">=", "value": 30}], "target": "SPY", "horizon": 20,
     "expect": "up", "start": "2012-01-01"},
    {"conditions": [{"series": "macro:VIXCLS", "op": ">", "value": 25},
                    {"series": "feature:spy_ret_5d", "op": "<", "value": -0.03}], "target": "QQQ", "horizon": 10,
     "expect": "down", "min_gap": 3},
    {"conditions": [{"series": "feature:curve_chg_20d_bp", "op": ">=", "value": 0.8}], "target": "XLF",
     "benchmark": "SPY", "horizon": 20, "expect": "over"},
    {"conditions": [{"series": "cause:economic_data", "op": ">=", "value": 1}], "target": "SPY", "horizon": 1,
     "expect": "down"},
]
ASOFS = [None, "2020-06-30"]


def labels(panel) -> list[dict]:
    """A fixed handful of counted brief labels on the synthetic panel's last 60 days."""
    days = panel.dates[-60::3]
    out = []
    for i, d in enumerate(days):
        out.append({"date": d, "source": "brief", "late": i % 7 == 6, "relation": "day",
                    "cause_type": "economic_data" if i % 2 else "own_results", "via": "rates",
                    "instrument": None, "tier": "weak" if i % 3 else "strong"})
    return out


def outputs() -> dict:
    from mca import synthetic
    from mca.stats import history_test

    p, _ = synthetic.make_panel()
    lab = labels(p)
    out = {}
    for i, spec in enumerate(SPECS):
        for asof in ASOFS:
            key = f"{i}|{asof}"
            try:
                out[key] = history_test.run(p, spec, pd.Timestamp(asof) if asof else None,
                                            labels=lab if history_test.uses_labels(spec) else None)
            except history_test.SpecError as e:
                out[key] = {"error": str(e)}
    return out


def dump(obj) -> str:
    return json.dumps(obj, sort_keys=True, default=str, allow_nan=True)


if __name__ == "__main__":
    GOLDEN.parent.mkdir(exist_ok=True)
    GOLDEN.write_text(dump(outputs()) + "\n")
