# Goldfish Annotated Review Report

Status: resolved (auto accept, standing rule of 2026-11-13; 2026-12-31)

**Target:** `plan.md` (`full file`). Eight fresh-context reviewers: zoom-out, inventive catalyst, comprehension, design,
structural, style, implementation readiness, codebase details. The findings below are merged across reviewers.

Counts: PROPOSE FIX 15 (applied), CONTEST 3, ESCALATE 0, DECLINE 1.

|#|Severity|Finding|Reviewers|Result|
|---|---|---|---|---|
|1|Blocker|One shared failure counter: handshake failures count toward the 3 lost-connection checks, so a 4-minute restart can send a false alert.|catalyst, design, readiness, codebase, structural, style, comprehension|PROPOSE FIX: a counter per kind; test at several check offsets|
|2|Blocker|The reconnect limit is 200 s, not 150 s, and more than the 180 s grace period.|codebase, catalyst, design, structural, style, readiness, zoom-out|PROPOSE FIX: figure corrected. 180 s stays, because 3 new failed checks make it at least 300 s; tested with 200 s|
|3|Major|A "cannot verify" incident (monitor stopped) hides a later gateway failure that alerts today.|catalyst, design|PROPOSE FIX: one more message when the cause becomes definite; tested|
|4|Major|Rows of the result table overlap, and `activating` has two meanings.|all except zoom-out (Nit there)|PROPOSE FIX: ordered table|
|5|Major|`gateway_step` cannot tell a watchdog failure from a link failure; a link failure would restart the grace period.|readiness, codebase, catalyst|PROPOSE FIX: explicit result kind|
|6|Major|"Cannot verify" text would point to the watchdog for a monitor fault; alert text did not name its source.|catalyst, readiness, codebase, structural, comprehension|PROPOSE FIX|
|7|Major|The owner step can restart a healthy gateway when only the monitor is broken.|catalyst, design, zoom-out, style|PROPOSE FIX: source and log command in the alert; risk recorded|
|8|Major|A missing outage record does not prove live data (ignored write errors, unreported loss).|catalyst, design, structural, codebase, comprehension|PROPOSE FIX: risks recorded; detail renamed to `portfolio_monitor_live`; tests use the monitor's own store code|
|9|Major|The monitor has a retirement plan.|design|PROPOSE FIX: added to its list of users|
|10|Major|Timeouts, exit code of `is-active`, bad data and the "required" test were not specified.|readiness, codebase, catalyst|PROPOSE FIX|
|11|Major|No goals and non-goals; "out of scope" is not a technical reason.|structural, design, style|PROPOSE FIX|
|12|Major|Install steps lack paths, owner, mode, Fed-day window and the effect of a rollback.|comprehension, codebase, readiness|PROPOSE FIX|
|13|Major|Existing `main` tests would call the real host.|catalyst, readiness, codebase|PROPOSE FIX: mocked|
|14|Nit|The README says that no restart except the weekly one is scheduled, but the gateway restarts daily at 23:45 UTC.|design, structural|PROPOSE FIX: README corrected from the monitor log|
|15|Nit|Terms, dates of the outages, the third Sunday, line wrapping, headings.|comprehension, structural, style, design|PROPOSE FIX|
|16|Major|Use the HTTP health endpoint in place of the state file.|zoom-out|CONTEST: this unit would need the shared status token. The start order of this card excludes keys and access. See "Alternatives considered"|
|17|Major|Use one threshold of 8 and no waiting result.|zoom-out|CONTEST: the card's acceptance check asks for 3 failed checks. See "Alternatives considered"|
|18|Major|Replace the count with an elapsed-time rule of 300 s.|catalyst|CONTEST: same reason; the separate counter solves the same fault|
|19|Major|Read the last `ib_disconnected` reason from the monitor's journal to select the owner step.|catalyst|DECLINE: all 5 long outages had error 1100; a dependence on log text is not worth it now. The alert gives the command|
