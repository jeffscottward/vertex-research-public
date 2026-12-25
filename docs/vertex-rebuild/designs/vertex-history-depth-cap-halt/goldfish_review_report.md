# Goldfish review report: error 309 and the depth stream

- Document: [plan.md](plan.md), first version (a timed hold for ES and NQ after every error 309)
- Mode: consolidated report with all review rubrics (standing owner rule); resolution: auto accept
- Reviewers, each in a fresh context: zoom-out, inventive catalyst, comprehension, design critic, structural, style, implementation readiness, codebase details

## Result

The review changed the design. The first version cancelled ES and NQ on every error 309 and subscribed again after 120 to 1,800 seconds. The zoom-out reviewer showed that IBKR never refused ES or NQ: our own code cancelled them. The new version leaves them subscribed and uses the backoff that each feed already has. It removes code instead of adding a second backoff.

## Findings

| # | Severity | Found by | Finding | Resolution |
| --- | --- | --- | --- | --- |
| 1 | Major | zoom-out, design critic, catalyst | A refused SPY or QQQ snapshot must not end ES and NQ. The reason "another program may need the slots" has no present user, and the service cannot see the errors of other programs | Fixed: new design |
| 2 | Major | zoom-out | The growing hold is a second backoff beside the one of each feed | Fixed: only the backoff of the feed is used |
| 3 | Major | codebase details, design critic, readiness, zoom-out | A stale 309 flag survives the off switch and starts a hold later | Fixed: the flag no longer exists |
| 4 | Blocker | codebase details, catalyst, style, readiness, design critic | "`retry_at` is always before the hold ends" is false for a feed that already waits | Fixed: there is no hold |
| 5 | Major | codebase details, style, structural, design critic | The plan said one check for error 309, the code had two | Fixed: there is no special check |
| 6 | Blocker | readiness, codebase details, design critic, style | The installer refuses 08:30-16:00 New York time, not 07:00-16:00 | Fixed: phase 4 names both the installer hours and the operator rule |
| 7 | Blocker | readiness, codebase details, design critic | `install-history.sh` is a template, and the documented deploy script would ship version 1.0.0 | Fixed: phase 4 and `quantvps-status-endpoint.md` name `deploy-history-from-dir.mjs` and a version check |
| 8 | Major | readiness, codebase details | The installer also replaces the tailnet Caddyfile and reloads that container | Fixed: phase 4 compares the file first |
| 9 | Major | comprehension, design critic, zoom-out | "About one minute" is a lower limit, and the order on 2026-12-16 was not explained | Fixed: exact times of both cases, "upper limit is unknown" |
| 10 | Major | comprehension, style, catalyst, design critic | "Every minute" does not match 18,100 requests | Fixed: hours added |
| 11 | Major | readiness, codebase details | No phases, file table or test names | Fixed |
| 12 | Major | comprehension | Feed and tape stream are not defined; "halted" has three meanings | Fixed: terms added; `halted` is removed |
| 13 | Major | style | "Snapshot count grows" is false after 60 minutes | Fixed: "to at most 720" and `lastUpdate` |
| 14 | Nit | zoom-out, design critic | The deploy checks also pass on the old code after a restart | Fixed: acceptance check 7 |
| 15 | Nit | design critic | Pause the one-shots after an empty one | Declined: 4 of the 6 empty minutes caused no error, so the pause loses more snapshots than it saves; added to the rejected options |
| 16 | Nit | structural | Non-goals, the three-slot check and the graphic | Fixed |

## Second check of the new version

A second zoom-out review, a drift report (document against code) and a code review read commit 2734209f9.

- Zoom-out: no Blocker, no Major, 2 Nits. The three-slot test could not fail, and the retry rate was wrong for the first minutes. Both fixed.
- Drift report: 1 Blocker, 2 Major, 7 Nits, all text or test names. The Blocker: `/flow` shows the last recorded order book during an outage, not an empty one. All fixed.
- Code review: clean, one optional test name. Fixed.

No finding needs an owner decision.
