# Dilution score: offering filings that nobody read

![Before and after: an IPO prospectus alone gave 0 of 40 points for offerings and a score of 33; now offerings are missing data and there is no score](before-after.svg)

Card `vertex-edgar-dilution-score-untracked-offerings`, 2026-12-25. Research context only: no order,
arming or risk path, no migration.

## Problem

`sec-equity-catalysts` reads the full filing list (S-1, S-3, 424B5 and more) only of tracked stocks. A
market-wide scan also stores IPO prospectuses (424B4) of any company. `openbb.shortSqueezeDilution` took
any stored row as proof that offerings were checked, so an IPO stock outside the tracked list got
0 of 40 points and the text "No active S-3/ATM/secondary filings".

## Rule

- A stored row with a form other than 424B4 shows that the stock's own filing list was read. Only then
  does "no offering" score 0 of 40.
- An offering that is stored, also from a 424B4, always scores. With only 424B4 rows, `note` says that the
  offering count is a minimum.
- Otherwise `sec_equity_catalysts` is a missing signal, `metrics.activeShelfOrAtmCount` is null and `note`
  says "No stored S-3 or 424B5 offering filings".
- The score panel of `/stock/<symbol>` shows `note`. It replaces the permanent text that 0 points do not
  mean "none filed".
- Without offering filings, a dilution score needs two of: coming lockup, share growth, cash runway. A
  scored lockup then counts as the signal `sec_ipo_lockup`.

## Limits

- The rows cannot tell an unread list from a read list without share offerings. A tracked stock with no
  row (for example one that files only bonds) or with only a 424B4 therefore also reads as missing, and
  `note` names both reasons.
- The rows do not say when the list was last read. A stock that leaves the tracked list, or one that was
  read once with `--symbols`, can score 0 of 40 until its rows are older than 365 days. A stored read
  date for each stock would fix that; it needs a migration.

## Acceptance check

- A stock with only a 424B4 lockup has no offering factor, a null count, the note and no score.
- A stock with a lockup and an S-1 still scores 0 of 40 for offerings.
- A follow-on offering stored from a 424B4 still scores.

Tests: `packages/api/src/openbb-catalysts.test.ts` and `packages/api/src/openbb-server.test.ts`.
