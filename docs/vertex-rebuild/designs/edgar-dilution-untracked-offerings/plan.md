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

- A stored row with a form other than 424B4 proves that the stock's own filing list was read. Only then
  does "no offering" score 0 of 40.
- An offering that is stored, also from a 424B4, always scores.
- Otherwise `sec_equity_catalysts` is a missing signal, `metrics.activeShelfOrAtmCount` is null and `note`
  says "No stored S-3 or 424B5 offering filings".
- Without offering filings, a dilution score needs two of: coming lockup, share growth, cash runway.

A tracked stock whose only stored row is a 424B4 also reads as missing. That is the safe side, and it is
rare: an IPO has its public S-1 or F-1 in the same 365 days.

## Acceptance check

- A stock with only a 424B4 lockup has no offering factor, a null count, the note and no score.
- A stock with a lockup and an S-1 still scores 0 of 40 for offerings.
- A follow-on offering stored from a 424B4 still scores.

Tests: `packages/api/src/openbb-catalysts.test.ts` and `packages/api/src/openbb-server.test.ts`.
