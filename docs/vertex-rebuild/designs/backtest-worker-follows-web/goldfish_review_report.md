# Goldfish Review Report: `backtest-worker-follows-web`

- Document: `docs/vertex-rebuild/designs/backtest-worker-follows-web/plan.md`
- Date: 2026-12-26
- Mode: consolidated report with all review rubrics (stages 5 to 9), fresh-context reviewers
- Gate: Auto accept. Each PROPOSE FIX is applied to the document and to the code.

## Counts

|Stage|Reviewer|Findings|
|---|---|---|
|5|Zoom out|10|
|5|Inventive catalyst|8|
|6|Comprehension|12|
|7|Design critic|10|
|7|Structure and style|12|
|8|Intermediate zoom out (revised document)|8|
|9|Implementation readiness|12|
|9|Codebase details|12|

84 raw findings, merged into 27 items: 24 PROPOSE FIX (applied), 2 DECLINE, 1 CONTEST, 0 ESCALATE.

## Merged findings

|#|Severity|Finding|Decision|Result|
|---|---|---|---|---|
|1|Blocker|A pass killed between stop and start leaves the worker down, and the next pass reports success|PROPOSE FIX|State file `switching`; the next pass repairs first; test with a real kill|
|2|Blocker|After a Python lock change the script refuses forever, also after the packages are installed|PROPOSE FIX|The script compares the installed packages with the lock of the live commit|
|3|Blocker|The watched list misses the entry file and indirect imports (`strategy-dsl.ts`, `indicators`, `quantlab`, others)|PROPOSE FIX|Full list; a test follows all imports in both languages|
|4|Blocker|A worker that a person stopped fails the confirm step|PROPOSE FIX|An `inactive` worker is not started and not confirmed; test|
|5|Blocker|A worker in a crash loop (`activating`) is never repaired|PROPOSE FIX|Only an `active` unit waits; test|
|6|Major|The stated cause was a new request format. The stored error says that the options results differ|PROPOSE FIX|Problem section corrected with the error text and the run ID|
|7|Major|A web restart that ends during the start wait causes a false rollback|PROPOSE FIX|The script creates the pause file again and waits longer; test|
|8|Major|A release that never records its commit stops the script without an alert|PROPOSE FIX|Alert after 90 minutes; test|
|9|Major|That wait can alert when no watched path differs|PROPOSE FIX|The compare comes first; test|
|10|Major|A pause file older than 90 minutes from another process blocks each update|PROPOSE FIX|The script deletes it; test|
|11|Major|The results, alerts and counted attempts are not defined for each case|PROPOSE FIX|Table "Results of a pass"|
|12|Major|The dry check has no options run|PROPOSE FIX|New options case in the real-engine test|
|13|Major|The install and test commands are missing|PROPOSE FIX|Section "Commands"|
|14|Major|The unit files and install steps are incomplete|PROPOSE FIX|Unit files and README commands|
|15|Major|Three short outages stop the updates until a person acts|PROPOSE FIX|After 3 failures, one attempt every 6 hours|
|16|Major|The wait can be longer than the 10-minute limit of the API|PROPOSE FIX|10 minutes instead of 20; the remaining effect is in Risks|
|17|Major|The drill can touch the real worker|PROPOSE FIX|Scratch unit, state folder and pause file|
|18|Major|A changed log text breaks the script, and its tests still pass|PROPOSE FIX|A test compares both texts; comment in the worker|
|19|Major|The installed list of watched paths can be old|PROPOSE FIX|The script reads the list of the live commit; test|
|20|Major|The recovery needs the network and can pass the time limit of the unit|PROPOSE FIX|The recovery comes first and ends the pass; test|
|21|Major|The rollback does not cover the Python packages|PROPOSE FIX|Limit in Risks; steps in the README|
|22|Major|Terms, alternatives and security limits are missing or unclear|PROPOSE FIX|New sections and a definition of "in sync"|
|23|Nit|Too many settings and test hooks|PROPOSE FIX|Tests replace commands through `PATH`|
|24|Nit|`rollback` and the attempt count can hold wrong values after a failed switch|PROPOSE FIX|Written only after a successful switch; recovery does not count; test|
|25|Major|Keep the tested checkout and switch a symbolic link|DECLINE|The in-place install takes seconds, and the change needs a new start script and a cleanup|
|26|Major|The worker sends its version with each claim, and the API refuses an old one|DECLINE|Changes the API contract; the worker would still be old. Listed as an alternative|
|27|Major|Run one options backtest after each switch|CONTEST|The dry check now runs one on the same machine with the same engine. The worker alert covers failures of live runs|
