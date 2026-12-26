# Goldfish annotated review report

**Target:** `docs/vertex-rebuild/designs/vertex-order-quote-capture-tca/plan.md`, revision 1. Review mode: consolidated report with all rubrics (standing owner choice 2026-11-15). Resolution gate: **auto accept** (standing owner exception 2026-11-13): every PROPOSE FIX is in revision 2; CONTEST and DECLINE stay as recorded here. No ESCALATE finding.

The reviewers ran in fresh contexts with the personas and standards of `google/elephant-goldfish-model` at `b60338c`. The pinned owner clone is not available in the cloud sandbox, so the version can differ from the pin.

Reports: `zoom_out_report.md`, `comprehension_report.md`, `critic_report.md` (design, then structure and style), `implementation_readiness_report.md`, `intermediate_zoom_out_report.md`.

|Id|Source|Severity|Finding|Decision|Result or reason|
|---|---|---|---|---|---|
|A1|S1, D1|Blocker|No "Alternatives considered" section|PROPOSE FIX|Section added|
|A2|Readiness 1|Blocker|`scheduleDatabaseTask` can throw and replace the result of a sent order|PROPOSE FIX|Capture: the whole step after the order is guarded; test added|
|A3|Zoom out M1|Major|Put the quote into the awaited intent row instead of a new table|CONTEST|The card asks for a new table. The order is refused when the intent row cannot be written, so measurement data must stay out of that write. Reason recorded in "Alternatives considered"|
|A4|Zoom out M2, D8|Major|Fill storage depends on the margin check; a missed afternoon loses fills|PROPOSE FIX|Dependency kept (no new service). Risk row, last stored fill time and "no fill stored" count added; timer check added to the rollout|
|A5|Zoom out M3|Major|Stored data without a reader|PROPOSE FIX|`mode`, simulated rows, `limit_price` and `quantity` removed. Sizes stay: the card asks for them "when known"|
|A6|Zoom out M4, Readiness 12|Major|Existing helpers not named|PROPOSE FIX|`parsePositionOptionContract`, `latestExecutions` (moved to the API package), `lastUsSession` named|
|A7|D2|Major|A resting order is measured against an old quote|PROPOSE FIX|Risk row; the report counts orders that filled more than 5 minutes after the send|
|A8|D3|Major|Markout sign text was wrong|PROPOSE FIX|Text rewritten: markout includes the spread that was paid|
|A9|D4, Comprehension 3|Major|Closing orders never have a markout|PROPOSE FIX|Stated in bold in "Markout times"; the count is shown per markout|
|A10|D5|Major|120 seconds is long for a cost in cents|PROPOSE FIX|Limit kept (existing rule of go-live drafts); the report shows the average quote age|
|A11|D6, T3, Readiness 9|Major|Age of the IBKR mark is not known|PROPOSE FIX|The "10 minutes" claim is removed; the risk is stated|
|A12|D7, Readiness 2 and 3, Comprehension 5|Major|Refused orders would count, or be measured against an old quote|PROPOSE FIX|Only `placed` and `unknown` orders are stored|
|A13|D9, T2, D16|Major|Goals promise more than the rules|PROPOSE FIX|Goals and success condition rewritten; low coverage before the ticket card stated|
|A14|D10|Major|Averages mix cheap and expensive options|PROPOSE FIX|Share of the quoted spread paid added|
|A15|D11, Comprehension 2|Major|Markout with a missing mark undefined|PROPOSE FIX|Every fill needs a mark|
|A16|T6, Comprehension 4 and 6|Major|Reasons have no definition or order|PROPOSE FIX|Ordered list in rule 3|
|A17|T5, Comprehension 1|Major|How agent keys are refused was not named|PROPOSE FIX|Allow-list in `handler.ts` named; tests for viewer and key|
|A18|S2, S3, D18|Major|No risks section and no overview in Part 1|PROPOSE FIX|"How it works" and "Risks and limits" added|
|A19|T4, Comprehension 10|Major|Owner decision not explained|PROPOSE FIX|First paragraph and rollout rewritten|
|A20|Readiness 4|Major|Without a scheduler the write ran detached|PROPOSE FIX|Without a scheduler nothing is stored|
|A21|Readiness 6 and 7|Major|Contract keys differ and readers filter crossed quotes|PROPOSE FIX|One key function; the hook sits on the parsed rows before the filter|
|A22|Readiness 10 and 11|Major|Paper account and hand-over of the snapshot|PROPOSE FIX|Account mode `live` required; recorder runs after a finished check|
|A23|Readiness 13, 15, 18 and 19|Major|Columns, checks, file list, steps missing|PROPOSE FIX|Added|
|A24|Readiness 14|Major|A failed write looks like a missing quote|PROPOSE FIX|Failure event added|
|A25|Comprehension 7 and 8|Major|Unreadable time, corrected fills|PROPOSE FIX|Rules added in Recorder and Report|
|A26|Comprehension 9, T9|Major|Order terms not defined|PROPOSE FIX|Terms table added|
|A27|Zoom out N1, N2, N3; Readiness 5, 8|Nit|Marks table, 15-minute limit, 5-second limit|PROPOSE FIX|Marks are columns; both limits removed; insertion order decides what is dropped|
|A28|Zoom out N4|Nit|Part 2 names private functions|DECLINE|The names tell a reviewer where the order path changes|
|A29|D12, D13, D14, D15, D17, T7, T8, T10, T11, T12, S4, S5, S6, T1, Zoom out N5, Readiness 16 and 17, Comprehension 11 to 17|Nit|Wording, structure rules, headings, pictures|PROPOSE FIX|Applied|
|A30|Readiness 20|Nit|No proof in the repository that combo leg fills carry the order ref|PROPOSE FIX|Checked on the first real combo fill (rollout); see B8|

## Second zoom out (revision 2, `intermediate_zoom_out_report.md`)

|Id|Severity|Finding|Decision|Result or reason|
|---|---|---|---|---|
|B1|Major|An IBKR time parser exists in the web app|PROPOSE FIX|`parseIbkrClock` is moved to the API package and reused|
|B2|Major|The margin alert rollback also stops the fill storage|PROPOSE FIX|Warning in `docs/vertex-rebuild/margin-alert.md`|
|B3|Major|Late fills are promised but not in the output|PROPOSE FIX|`restedOrders` in output, rule for a null time|
|B4|Major|The capture call has no order ref|PROPOSE FIX|Signature corrected|
|B5|Major|Separate date filters can split an order|PROPOSE FIX|Selection by order|
|B6|Nit|No reason for the middleware|PROPOSE FIX|Reason added|
|B7|Nit|Rule 4 against unknown outcomes|PROPOSE FIX|Reworded|
|B8|Nit|Permanent id fallback without evidence|PROPOSE FIX|Removed; check on the first real combo fill|
|B9|Nit|Stored fields without a reader|DECLINE|Quote source is asked for by the card; the mark times are evidence|
|B10|Nit|Slippage is not a separate question|PROPOSE FIX|Identity stated|
|B11|Nit|Goal 3 incomplete|PROPOSE FIX|Goal updated|
