# intermediate zoom out report

Stage 8, goldfish egm-zoom-out on the resolved plan, 2026-12-14.

**Next action:** fix ZO8-1 in `plan.md`, under "Collector: job `cross-asset-prices`" in the "Window" bullet. It is the only finding that changes runtime behaviour.

**Verdict:** the plan passes Zoom-Out with changes. 0 🔴, 2 🟡, 4 🟢. The stage-5 fixes hold up without adding complexity: the ownership map, the read range from 2011-12-26, the reused `pearson`/`isoWeekStart`/`toWeekly`/`newYorkDate` (all four are exported), and the Yahoo-only exception. The one new mechanism with a problem is the Sunday full refresh.

| id | sev | location | problem | fix |
| --- | --- | --- | --- | --- |
| ZO8-1 | 🟡 | Collector → Window, Schedule, Size; Risks → Split row | Any run without `--since` on a New York Sunday reads from 2000. The step runs every 3600 s inside `daily@00:30-06:00`, so the full refresh happens about 6 times each Sunday: about 690k row upserts and about 350 chunks, not the 115k and 58 that "Size" states. No evidence that one 58-chunk post fits the 330 s step timeout. You cannot add a separate weekly step: `infra/openbb/rig/install.test.ts` requires exactly one step per job and allows only `--window`. | Preferred: delete the weekday branch. Add `events=splits` to the same chart request; `parse_yahoo_events` in `services/openbb/vertex_openbb/jobs/dividends.py` already parses splits from this endpoint. When a split falls in the 10-day window, refetch that one series from 2000. This also fixes the "up to 7 days on the old scale" gap: a SOXX split inside #11's 20-row window currently gives a wrong correlation for up to a week. Trade-off: corrections Yahoo makes to rows older than 10 days are no longer picked up; say so in the risk row. If you keep Sunday instead: state "about 6 full runs each Sunday", fix the Size line, and add one timed Sunday run to Phase 4. |
| ZO8-2 | 🟡 | Risks → "Load of each read" + Goals → "history from 2000-01-01" | Nothing reads before `CROSS_ASSET_READ_FROM` (2011-12-26). About 45% of stored rows, and of every full-refresh rewrite, are kept for no current reader (AGENTS.md rule 12). | Either name the reader of the 2000–2011 rows (for example the batch2 card), or start the backfill and any refresh at 2011-12-01. |
| ZO8-3 | 🟢 | Ingest and series ownership; `openbbSeriesJob` | "Every other id → `cboe-vol-indices`" is a fallthrough. Today the `seriesId` enum blocks unknown ids, but a future daily_series id that is not added to a list would silently belong to the Cboe job. | Map `OPENBB_VOL_INDEX_IDS` to `cboe-vol-indices` explicitly. Have any other id return no job, which `jobWritesSeries` then refuses. |
| ZO8-4 | 🟢 | Non-goals | The 13 sector ETFs are now stored nightly from Yahoo. `/sector-rotation` still reads them live (IBKR first, Yahoo for gaps). Two sources for the same closes can disagree between `/markets` #11 and `/sector-rotation`, and the plan does not say this is intended. | Add a non-goal: "`/sector-rotation` keeps its on-demand reads; moving it to the stored rows is a separate card." |
| ZO8-5 | 🟢 | API → `grade`; Phase 2 step 2 (`CROSS_ASSET_GRADES`) | Research grades are hard-coded constants. Once card `vertex-fom-checks-batch2` grades #11–#13, the code and research/backtests/fom-signals/README.md (gap-analysis PR) will disagree, and nothing in the plan says who updates the constant. | Add one line: the batch2 card updates `CROSS_ASSET_GRADES` and the card test. |
| ZO8-6 | 🟢 | Phase 4 step 3 (`listSeries` check) | The check before the backfill has no outcome. If an id is already stored under another source, `upsertPoints` only appends, and the full refresh then silently stops applying to that series. | Add: "if one is found, stop and ask the owner before the backfill." Do not delete the series in this card. |

One fact from checking the repo: this worktree already contains part of the implementation (`cross_asset.py` with `FULL_REFRESH_WEEKDAY = 6`, the steps line, `openbbSeriesJob`). The ZO8-1 change therefore also means editing that code, not only the plan.

Next: rewrite the "Window" bullet for ZO8-1 to use the split-triggered refetch, then update the Size line and the Split risk row to match. About 10 minutes of plan edits.

## Resolution (auto accept)

- ZO8-1 PROPOSE FIX applied: the Sunday full refresh is replaced by a split-triggered read of one series from 2011-12-01 (`events=split`).
- ZO8-2 PROPOSE FIX applied: backfill and split reads start at 2011-12-01.
- ZO8-3 PROPOSE FIX applied: `openbbSeriesJob` maps vol ids explicitly and returns null for any other id.
- ZO8-4 PROPOSE FIX applied: non-goal for `/sector-rotation`.
- ZO8-5 PROPOSE FIX applied: card `vertex-fom-checks-batch2` updates `CROSS_ASSET_GRADES`.
- ZO8-6 PROPOSE FIX applied: an id stored under another source stops the backfill and goes to the owner.
