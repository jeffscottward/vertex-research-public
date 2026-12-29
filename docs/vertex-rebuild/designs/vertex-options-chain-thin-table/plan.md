# Options chain: list the contracts that IBKR lists when Yahoo refuses

![Before and after](before-after.png)

Card `vertex-options-chain-thin-table-preopen`, 2026-12-29. Bug fix. Read-only market data: no order, risk or trading-unit change.

## Problem

On 2026-12-29 at 08:59 New York time `/stock/AAPL`, expiry 2027-01-15, showed 9 strikes and 10 contracts. The user had chosen 20 strikes. The other cells said "no contract". Yahoo refused the server (HTTP 429).

Measured on the live site before the open (raw answers in the job report):

|Page|Shown|IBKR's answer for the same expiry|
|---|---|---|
|AAPL 2027-01-15|10 contracts|120 contracts, all with an ask, 95 also with a bid|
|KO 2027-01-15|5 contracts|72 contracts, no quote (each row timed out)|
|PLUG 2027-01-15|error 503 "Yahoo refuses requests"|24 contracts, no quote|

The raw answers are on `omarchy-rig` in `~/Documents/reports/vertex-options-chain-thin-table-preopen/`.

## Cause

1. `mergeOptionsChain` takes its strikes from three sources only: IBKR live quotes, Quant Data rows and the Yahoo list. Closing, off-hours and stored quotes fill a price, but they never add a contract. The card `vertex-options-chain-frozen-quotes` chose this on purpose: an added strike without an IV would hide the at-the-money (ATM) values.
2. Before the open the IBKR live read is off and Yahoo refuses. Only Quant Data is left.
3. Quant Data has values for few contracts before the open: AAPL had 8 with an IV and 4 with an order-flow print, 10 different ones together. On the evening of 2026-12-28 Yahoo also refused and IBKR's live read was also off, and the page had 97. So these 97 came from Quant Data too: its list shrinks between the evening and the morning. The provider does not document when.
4. Without any Quant Data row for the expiry there is no chain at all. The request fails before IBKR's closing quotes are read (PLUG).

## Words

- *Closing quote*: IBKR's last quote of the last session. *Off-hours quote*: what IBKR sends before the open in its place. *Stored quote*: from the newest chain snapshot in Postgres, at most 5 days old.
- The page first asks with `quoteFallback: "stored"`. When the answer says that closing quotes are pending, it asks again with `"closing"`.
- IBKR answers for the 60 strikes nearest the price, in waves of 12, for at most 14 s. So its answer can be a part of the list.

## Fix

1. **IBKR's closing answer adds contracts.** Each row that IBKR confirmed is a contract: a row without an error, or one with a data type (a timeout after IBKR accepted the contract). A row with `no_security_definition` is none. A contract without a price shows "no quote". The answer's expiry list is used too. The live read does not change: the snapshot collector stores what it returns.
2. **Stored quotes add contracts while Yahoo gives no list.** A contract stays listed until its expiry. So the first table is already full, and it does not shrink when IBKR's part arrives.
3. **"No contract" is gone.** A cell without a contract says "not sent": no source sent it, and it can still be listed.
4. **No current chain is not the end.** When Yahoo did not answer and no source has a contract, `optionsChain.chain` with `quoteFallback` uses the stored chain, or else waits for IBKR's closing answer. Without a requested expiry it takes the nearest open one of IBKR's answer, or else of the stored chain. The old error returns when there is no contract either, or when Yahoo says that the symbol does not exist. A typed error carries the reads to this step, so failures stay uncached and the other procedures keep their error.
5. **ATM values skip strikes without an IV.** The ATM IV card and the IV-based expected move use the nearest strike with an IV, and the card and the note name it. The straddle-based move still uses the nearest strike only.
6. **Open interest.** Nasdaq is asked when past sources can add contracts. Without it the added contracts would hide the put/call ratio.

The labels of PR #731 stay: closing (dashed), off-hours (wavy), stored (italics).

Out of scope: an IV or Greeks for the added contracts (no source sends one then); the reason why Yahoo refuses.

## Detailed Implementation Plan

|File|Change|
|---|---|
|`packages/api/src/server/options-chain-source.ts`|`OptionsListedContract`; optional `listed` and `expiries` on `OptionsClosingSnapshot`; `expiry` optional in `OptionsClosingQuoteSource.read`|
|`packages/api/src/server/options-chain-ibkr.ts`|The closing read fills `listed` and `expiries`|
|`packages/api/src/options/options-chain-merge.ts`|Strikes from closing quotes, `listed` and (without Yahoo's list) stored quotes; IBKR status `used` with "Listed contracts only: no closing or off-hours quotes from IBKR"; `nasdaqSkipReason(…, moreContracts)`|
|`packages/api/src/options/options-chain-closing.ts`|The text "for other strikes" is gone: it cannot occur|
|`packages/api/src/server/options-chain.ts`|`NoCurrentChain` error and `readWithoutChain`; cache key `nearest`; the evening cache keeps the closing quotes and the union of `listed` per expiry, also for a busy or failed read; an answer with only the list is kept for 60 s, so the page's second request and a reload do not start a new 14 s read|
|`packages/api/src/options/options-expected-move.ts`|Straddle from the nearest pair, else the IV of the nearest pair with one|
|`packages/api/src/contracts/options-chain.ts`|Comment: "stored" can wait when no other source has a contract|
|`apps/web/src/features/stock-detail/`|`chainSummary` has `ivStrike`; "not sent" in the table and the lambda chart|
|`docs/data-sources-and-platform-roles.md`|The new rules|

Tests: `options-chain-{ibkr,stored}.test.ts`, `options-chain.test.ts`, `options-expected-move.test.ts`, `options-chain-table.test.tsx`, `options-lambda-chart.test.tsx`, `stock-detail-workspace.test.tsx`. They cover the AAPL, KO and PLUG cases. The old assertions "an IBKR-only strike is not added" and "a stored-only strike is not added" are reversed on purpose.

## Risks

- After a stock split a stored snapshot can add old strikes for at most 5 days, only while Yahoo refuses. The page shows its date.
- The IBKR wait of up to 15 s comes after the other reads (2 s on 2026-12-29). In a slow case the page first says "no answer after 30 s" and then shows the late chain.
- When IBKR is busy on the first read and nothing is stored, the old error stays until a reload.
- A page that failed before now causes one closing read per try. This read shares a lock with the order ticket's option quotes.

## Test and revert

`pnpm exec vitest run packages/api/src/options packages/api/src/contracts apps/web/src/features/stock-detail`. A replay of the saved morning answers gives AAPL 60 strikes and 120 contracts, KO 36 and 72, PLUG 12 and 24. Live, before the open with Yahoo refused: `/stock/AAPL` shows the 20 chosen strikes with calls and puts, and KO and PLUG show a table. Revert the PR to undo it; no data or schema changes.
