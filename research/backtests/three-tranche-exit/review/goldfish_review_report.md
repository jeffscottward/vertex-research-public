# Design review report

Seven fresh-context reviewers read the first draft of `design.md` on 2026-12-31 (altitude, contradictions, comprehension, design critique, structure and style, implementation readiness,
codebase details). They raised 66 findings, many of them the same. All were resolved before the first run that computed a test-period return.

| Finding (reviewers) | Severity | Result |
| --- | --- | --- |
| Fewer than 100 bearish test trades with 21 sessions between signals (3) | Blocker | Fixed: 10 sessions. The reviewers saw counts only |
| "Ideal" T2 lands next to T3 or T1, so three parts become two (1) | Blocker | Fixed: T2 by a 50% hit rate; "ideal" is a sensitivity run |
| "Doubled spreads" not defined (6) | Blocker | Fixed: per leg around the mid, targets unchanged |
| Verdict had gaps: no split date, no result for "no room" (4) | Blocker | Fixed: ordered list of results |
| Expiry session without a quote had two rules (6) | Blocker | Fixed: intrinsic value, no target or stop check |
| Three parts could pass although one target is better (4) | Major | Fixed: "simpler exit preferred" |
| "Less risk" had no error margin, or asked for too much return (4) | Major | Fixed: interval of the drawdown ratio, and gain per drawdown in both halves |
| Break-even stop had a one-day delay that the T−3 close does not have (1) | Major | Fixed: same close; the delay is a sensitivity run |
| Empty 0/0 quote records count as quotes (1) | Major | Fixed: ask must be above 0 |
| Existing trade builders are for calls only and keep no quote flag per session (6) | Major | Fixed: own builder on the shared loader |
| Loader must get fill dates, not signal dates (1) | Major | Fixed |
| "Both errors work against the targets" is false with a stop (6) | Major | Fixed: text corrected |
| 2017-2025 is not unseen data (1) | Major | Fixed: stated under risks |
| Prior results were quoted too broadly (2) | Major | Fixed |
| Estimate intraday touches with the delta of the day before (1) | Major, part of a finding | Contested: it would mix model prices into a real-quote study. Stated as a limit |
| Terms, order of events, fallback count, helper names (all) | Nit | Fixed |
