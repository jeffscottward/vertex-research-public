# EGM review: options chain lists the contracts that IBKR lists

![Before and after](before-after.png)

Plan: [plan.md](plan.md). Mode: consolidated report with all rubrics. Date: 2026-12-29. Six fresh reviewers read the first version of the plan: zoom-out, inventive, comprehension, design, implementation readiness, codebase details. The second zoom-out stage did not run as its own pass. All fixes were accepted automatically (standing rule).

|#|Finding|Raised by|Priority|Result|
|---|---|---|---|---|
|1|`listed` on the live read puts empty contracts, labelled as Yahoo's, in the snapshot store|design, zoom-out, inventive, readiness, codebase|Blocker|Fixed: only the closing read has `listed`|
|2|A straddle of a farther strike holds intrinsic value, so the expected move is too large|design, zoom-out, inventive, codebase|Blocker|Fixed: only the IV can come from a farther strike|
|3|"IBKR names every contract" is false: the answer can be a part, and a timeout does not prove a contract|codebase, design, inventive, zoom-out|Blocker|Fixed: a row counts when IBKR gave a data type; the KO and PLUG rows have one|
|4|A partial IBKR list switches off a fuller stored list|codebase, design, inventive, comprehension|Major|Fixed: stored contracts count until Yahoo gives its list|
|5|The mechanics of the fallback are open: lost reads, cache, nearest expiry, busy|readiness, codebase, design|Blocker|Fixed in the plan and the code|
|6|"stored" must not wait for IBKR|zoom-out, inventive, codebase, design|Major|Fixed: it waits only when nothing is stored|
|7|Yahoo's "not found" must not start an IBKR read|codebase|Nit|Fixed|
|8|The card and the table can name two ATM strikes|design, inventive, codebase|Major|Fixed: the ATM strike stays, the card names the strike of the IV|
|9|Nasdaq is skipped in the PLUG case; the put/call ratio can disappear|codebase, readiness, inventive|Major|Fixed|
|10|"No contract listed" is said without a full list|design|Major|Fixed: "not sent"|
|11|Test files, reversed assertions, contract comment and doc sentences are missing|readiness, codebase|Major|Fixed|
|12|Unclear words, caches, waits and counts|comprehension, readiness|Major|Fixed: "Words" section, risks|
|13|Busy IBKR and nothing stored leaves the error|design, codebase, inventive|Major|Contested: an empty table that loads needs a new page state; the case is short and a reload repairs it. Named in the risks|
|14|A distance limit for the IV strike|design, codebase|Major|Contested: strikes of a low-priced stock are 10 to 50 % apart, so a percent limit hides correct values. The strike is shown|
|15|One deadline below 30 s for the whole request|design, codebase|Major|Contested: the page accepts a late answer; measured reads took 2 s plus 14 s|
|16|Remove stored quotes as a source of contracts|zoom-out|Major|Contested: they make the first table complete while IBKR loads|
|17|A split check for the stored chain|inventive|Nit|Contested: at most 5 days and only without Yahoo. Named in the risks|

No finding needed an owner decision.
