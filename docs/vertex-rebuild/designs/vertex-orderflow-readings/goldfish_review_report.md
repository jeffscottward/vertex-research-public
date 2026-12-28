# Goldfish review report: order flow readings

- **Date:** 2026-12-27
- **Mode:** consolidated report with all review rubrics (standing owner rule)
- **Reviewers (fresh context, 8):** zoom-out, inventive catalyst, comprehension, design critic, structural, style, implementation readiness, codebase details
- **Raw result:** 1 Blocker (pause rule, readiness), all other findings Major or Nit. Many reviewers reported the same cause, so the table lists each cause once.
- **Resolution:** PROPOSE FIX edits applied without a menu (standing owner rule). No ESCALATE finding.

| # | Priority | Finding | Reported by | Decision |
| --- | --- | --- | --- | --- |
| 1 | Blocker | Pausing after a failed stream turns "Unknown" back into numbers; the 10 s silence rule conflicts with pause | all 8 | PROPOSE FIX: keep the liveness from before the pause; silence rule only while a request is open |
| 2 | Major | The silence rule sits beside the state machine; the badge would still say "Live stream" | zoom-out | PROPOSE FIX: a silent connection is a transport error for the whole panel |
| 3 | Major | One flag and one text for two volume limits | 6 reviewers | PROPOSE FIX: `volumeLimit` with one text per cause |
| 4 | Major | CVD can hold only part of the window after a service restart | 6 reviewers | PROPOSE FIX in part: `feed_start` detects a start inside the window. Gaps after a reconnect stay a stated limit, with a follow-up card |
| 5 | Major | Get complete totals and coverage from the history service | zoom-out, inventive, design | CONTEST: the task allows a web release only. Follow-up card |
| 6 | Major | A true zero CVD after "Reset vol" is called "trades missing" | 5 reviewers | PROPOSE FIX: known 0 with a live tape |
| 7 | Major | "First matching rule wins" is ambiguous across readings | 5 reviewers | PROPOSE FIX: the table names the readings per row |
| 8 | Major | OFI reasons are wrong for crossed, empty and locked books | 6 reviewers | PROPOSE FIX: current book state first, then the window |
| 9 | Major | `coveredSeconds` and `unknownSteps` are not defined | 4 reviewers | PROPOSE FIX: formulas and an example |
| 10 | Major | Give OFI its own accumulator, so a volume reset does not restart it | inventive, design | CONTEST: the iceberg scores use the same sum and would change. Restart causes are documented |
| 11 | Major | Freshness compares two server clocks | 3 reviewers | CONTEST: both services run on the same machine. Stated in section 4 |
| 12 | Major | "Reset vol" sends the phone's clock | design | PROPOSE FIX: send the server time |
| 13 | Major | The new book function repeats existing logic | zoom-out, codebase | PROPOSE FIX: export and reuse `aggregateSide` and `classifyBookState` |
| 14 | Major | Remove the chart line | zoom-out | CONTEST: the owner asked for "wherever it's relevant" and it is the only stock book screen. Added as goal 2 |
| 15 | Major | An open chart snapshot can be old | design, structural, comprehension | PROPOSE FIX: the line says "At this snapshot"; a stale cache gives Unknown |
| 16 | Major | "Pressure" is already a different number on `/flow` | zoom-out, codebase | PROPOSE FIX: label "Pressure gradient"; the table lists the existing numbers |
| 17 | Major | Card texts, types, phases and lab stream are not decided | readiness, codebase, style | PROPOSE FIX: text tables, types, four phases, exact lab frames |
| 18 | Major | Figure 1 shows dials, which need an invented scale | zoom-out | PROPOSE FIX: plain number cards |
| 19 | Major | The equal-weight claim is not exact | 5 reviewers | PROPOSE FIX: exact condition |
| 20 | Major | Risks miss access and browser load; no Databento price | design, structural | PROPOSE FIX: rows added; "price was not checked" stated |
| 21 | Major | Core terms are not defined | comprehension | PROPOSE FIX: "Terms" table |
| 22 | Nit | Replace the cancel-to-fill card with a footer note | zoom-out, inventive | DECLINE: the owner asked for the five indicators |
| 23 | Nit | CVD repeats "Net" from the volume card | zoom-out | DECLINE: the five are read together; it is the same field, so the numbers cannot differ |
| 24 | Nit | Wording, headings and captions | several | PROPOSE FIX: applied |

## Second round (zoom-out and implementation readiness on the revised document)

No Blocker. Every Major was accepted.

| # | Finding | Decision |
| --- | --- | --- |
| 25 | `feed_start` must also cover a live tape with no trade yet, or CVD shows a false 0 after a service restart | PROPOSE FIX |
| 26 | "Reset vol" would send an old time while paused, interrupted or on a recorded book | PROPOSE FIX: the button is enabled only on a live stream |
| 27 | "Window volume" shows a net number that the CVD card calls unknown (this also corrects the reason given for finding 23) | PROPOSE FIX: "Net unknown" |
| 28 | Phase 2 did not build without the panel's snapshot literals | PROPOSE FIX: files added |
| 29 | Texts claimed more than the rules prove ("More than 200", "started") | PROPOSE FIX: new texts |
| 30 | Chart line: order of checks, empty book, stale text | PROPOSE FIX |
| 31 | No mechanism for closing one silent connection | PROPOSE FIX: one abort signal per connection |
| 32 | Data shapes and function signatures were missing | PROPOSE FIX: added |

## After the code

- The repository's status language guard does not allow "Unknown" or "Unavailable" as displayed text. The cards name the state instead ("Old book", "One-sided book", "No order data"). The internal states are `no_value` and `no_data`.
- Two fresh code reviews and one design-versus-code check changed the OFI window rule (old books), the shared rule for the net volume, the "Since reset" label, the OFI on heartbeats and several sentences of the design. The pull request lists them.
