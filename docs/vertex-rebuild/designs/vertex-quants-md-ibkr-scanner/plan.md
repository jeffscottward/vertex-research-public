# IBKR scanner discovery for pick lists and the research screen

![Before and after](before-after.svg)

- **Card:** vertex-quants-md-ibkr-scanner
- **Date:** 2026-12-23
- **Status:** Implemented
- **Upstream:** `GET /api/scanner` of `ibkr-monitor.service` on QuantVPS (IB client 195), live since 2026-12-22. This change is the Vertex side only.

## Problem

`/pick-lists` and `/research/screen` show only names that somebody already put in a list or in the research catalog. IBKR can rank the whole US market by a factor (momentum, option volume, implied volatility), but Vertex could not read that ranking.

## Acceptance check

1. `ibkrMonitor.scanner { preset }` returns the ranked names of one of 8 fixed presets. It sends one `GET /api/scanner` to the loopback ibkr-monitor with the filters that the answer states, and nothing else.
2. A scan that did not run (bridge down, account mode mismatch, IBKR error) returns `error` text. An answer marked stale counts as not run. The page shows that text, never "no matches".
3. `valuationScan.sectors { symbols }` returns the sector and industry of up to 50 symbols from the newest stored valuation scan. BRK.B finds a row stored as BRK-B.
4. The panel on `/pick-lists` runs a scan on a click, groups the names by sector (theme) and saves the result as a dated pick list with source `ibkr-scanner`, method `adapter`. "Run screen" and "Make bucket" of the pick list then work as for every other list.
5. The panel on `/research/screen` shows for each name the action and score of its stored report, or "No report". A scan changes no score, no action and no stored row.
6. Both procedures are operator-only. Guests are refused. The agent viewer can read and cannot save.
7. No order path: no new write to a broker, no new IB connection, no new database table.

## Design

| Part | File |
| --- | --- |
| Contract, presets | `packages/api/src/contracts/ibkr-scanner.ts` (part of `ibkrMonitor`) |
| Proxy and allow-list | `packages/api/src/server/ibkr-monitor.ts` |
| Themes and pick-list mapping (pure) | `packages/api/src/pick-lists/ibkr-scanner-list.ts` |
| Sector lookup | `valuationScan.sectors`, repository `sectorsOf` |
| Panel | `apps/web/src/components/portal/ibkr-scanner/` |

- **Presets, not free scan codes.** The 8 presets are the allow-list of the ibkr-monitor handler. The filters come from the Vertex table and are sent on each request, so the page states what was scanned.
- **Two requests, not one.** The proxy frees the request's database slot before it waits for IBKR (up to 10 seconds), and that slot does not come back in the same request. The sector lookup is therefore its own procedure. When it fails, the scan stays on the page with a note.
- **Sector source.** The stored valuation scan first: it has a sector for US listed stocks, and one name per sector. The sector that IBKR sent is used only for a name the stored scan does not have. A name in neither (for example an ETF) is in the group "No stored sector".
- **No prices.** The handler sends no price, change, volume or implied volatility values, so the contract has none. "Run screen" on the saved list reads the bars.
- **On demand only.** No timer and no polling: IBKR limits scanner subscriptions, and the handler runs at most 2 at a time.
- **Save.** The save uses the existing `pickLists.import`, one list per preset. A second save on the same New York date replaces that day's snapshot; other dates stay.

## Not in scope

- Scan results as an input of a score, an action, an alert or an order.
- A scheduled scan or stored scan history (a saved list keeps the dated snapshots).
- Free filters and other markets.

## Risk and revert

Read-only. Revert the merge commit; no migration and no stored data depend on it, and saved lists stay normal pick lists.
