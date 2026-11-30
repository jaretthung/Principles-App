# Calibration baseline

The first full calibration, kept so the next one can be compared with it.

- Produced by `mca calibrate --detail` in the manual workflow, run
  [46304827162](https://github.com/jaretthung/Principles-App/actions/runs/46304827162),
  at commit `d8f5752` (2026-11-29). Span 2023-12-01 to 2026-11-27: 748
  ordinary days, plus the known shock days 2020-03-16, 2024-08-05 and
  2025-04-04, scored apart.
- Copied byte for byte from that run's artifact (relayed through manual run
  46320920224, task `magnitude`, which printed each file's sha256 before
  encoding it):

  | file | sha256 |
  |---|---|
  | calibration.json | 950ff9f4c6b71d75e67f50e9c9fef8399df2405a4f323734ee4f1fedbe5d7056 |
  | calibration.txt | 0889f5a99880cfd88929b1bd5de38a8b4178458f9a5b4546f9eb3598c4a72b96 |
  | calibration-detail.json | 1db2c911af2c2724e0d76261ae89832c5124afb3e5a2b7c0bb4d62cba0c3d88a |
  | calibration-detail.txt | d1e571bdf3baf82c1da774f161527ec63536712329bace9105bc81b118976582 |

- `magnitude.txt` / `magnitude.json`: `mca magnitude calibration.json` over
  these rows (read-only; nothing is re-scored).

These files were written before the report carried the hindsight caveat:
every day is scored on today's members and weights, so the rates describe
the stocks that survived to today, not the market as it stood on each day.

Nothing here changes a threshold, a rule or stored data.
