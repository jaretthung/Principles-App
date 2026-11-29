# Reading view

The web app for reading each day's brief. Built with Next.js (App Router).
For now it reads saved fixtures, so it needs no database and no keys.

```bash
cd web && npm ci
```

```bash
npm run dev
```

Open http://localhost:3000/days.

## What it shows

- **Trading days** (`/days`): every day with its verdict (quiet, busy, unusual),
  how many moves were flagged, and how many chance alone would flag.
- **A day** (`/days/YYYY-MM-DD`):
  1. **Chance panel.** It comes first: every test run that day is one cell,
     flagged tests are filled in, and an outline marks how many chance alone
     would flag.
  2. **Data-quality notice.** Shown only when the checks skipped a suspect move.
  3. **The day at a glance.**
  4. **Cards,** rarest first.

  Each card reads in one order: what happened, how rare it was, why, and what
  backs it up. The "why" slot already handles every Phase 2 state (explanation,
  no clear cause found, held back), so Phase 2 only has to fill it in.

## Rules the code keeps

- **Numbers come straight from the data pack.** They are formatted in one place,
  `lib/format.ts`: signed, with a true minus sign (U+2212), and missing values
  shown as "n/a". No component builds number text by hand.
- **Rarity is a count of days, not a percentage.** It reads "the most extreme of
  the 2,520 days on record" or "as extreme on 3 of the past 2,520 days (about 1
  in 840)", using the analyst's stored `n_as_extreme`. The count can never claim
  more days than were actually counted.
- **Direction is never shown by colour alone.** Every number has a sign, and
  the sentence says rose or fell. Returns are shown in neutral colours.
- **Cards are addressed by the analyst's stable id** (e.g. `size-brk-b`), never
  by position.
- **One module knows where briefs come from:** `lib/briefs.ts`.

## Data

`fixtures/briefs.json` holds five days from the analyst's **synthetic** market:
two unusual, one busy, two quiet. To regenerate it, run this from the repo root:

```bash
analyst/.venv/bin/python web/scripts/make_fixtures.py
```

To read the live `briefs` table instead, set:

```
MCA_DATA_SOURCE=supabase
NEXT_PUBLIC_SUPABASE_URL=...
NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY=...
```

Row level security only lets signed-in readers see briefs, and the web app
never uses the service-role key. Sign-in is not built yet: the method is the
owner's choice, and the auth check will live in one place.

## Tests

```bash
npm test
```

```bash
npm run e2e
```

- `npm test` runs the unit and component tests: the formatter (sign, minus sign,
  n/a, the top-of-scale and 100% boundary cases), the card sentences, and the
  Phase 2 explanation states.
- `npm run e2e` runs the end-to-end tests: every fixture day renders, the quiet
  wording appears on quiet days, nothing scrolls sideways at 320px, and axe
  (WCAG 2.1 A and AA) passes at 320px, on desktop and in dark mode.
