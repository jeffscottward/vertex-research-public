# Resolution of the plan review findings

![Before and after](./before-after.png)

Target: [plan.md](./plan.md). Mode: consolidated report with all rubrics. Ten fresh reviewers in five stages; all reports were read in full.

|Result|Count|
|---|---|
|PROPOSE FIX, applied (auto accept, owner rule 2026-11-13)|13|
|CONTEST, not applied|5|
|ESCALATE|0|

|ID|Priority|Finding|Decision|What was done, or why not|
|---|---|---|---|---|
|A1|Major|No alternatives in the plan (locked fields, counter, compare at Confirm, AbortSignal)|PROPOSE FIX|Section "Alternatives considered" added.|
|A2|Major|The random test cannot fail for the planned deliberate errors|PROPOSE FIX|The test compares with a small model after each step and checks every render. Five deliberate errors each fail it.|
|A3|Major|Paper ticket: state names, union type, `initialDraft`, "Close", error text not specified|PROPOSE FIX|Section 3 names each case.|
|A4|Major|Fields stay editable during a send in the two dialogs; the result text names no price|PROPOSE FIX|Fields locked with `sending \|\| sent`; a failed send unlocks them.|
|A5|Major|Abandoned previews still use the server limit; paper has 30, not 20|PROPOSE FIX|Risk row corrected.|
|A6|Major|"Order value" and the paper "Fill immediately" checkbox undefined|PROPOSE FIX|Defined as the fields sent to the preview; the checkbox is named as the exception.|
|A7|Major|Evidence covers two of five tickets; the paper row is not exact|PROPOSE FIX|Table has one row per behavior; the new tests fail on the baseline for all five tickets.|
|A8|Major|`vertex-orders.tsx` and `vertical-ticket.tsx` reverse a behavior that was on purpose|PROPOSE FIX|Reason added to "Affected tickets".|
|A9|Major|Invalid numbers share a key|PROPOSE FIX|Stated in section 2.|
|A10|Nit|Error text: old error can come back, or go away on an edit|PROPOSE FIX|The hook reports a failure to the existing `message` state, so the text behaves as before.|
|A11|Nit|File list, `try` around the request, `busyRef`, document sentence, seeded generator, unmount coverage|PROPOSE FIX|Added.|
|A12|Nit|Wording ("no handler can forget it", "find", button names, acceptance text)|PROPOSE FIX|Reworded.|
|A13|Nit|Paper stays editable during a send|PROPOSE FIX|Reason added.|
|B1|Major|Send the fields on the screen, so that the server refuses a difference|CONTEST|The hook already makes both equal. The change would alter what five order paths send; the card says that the token use stays as it is.|
|B2|Nit|Clear the review after a failed send|CONTEST|Some refusals keep the token valid, so a second press can be correct. Existing behavior, not this bug.|
|B3|Nit|Two mechanisms (key comparison and effect) for one rule|CONTEST|The comparison is the rule; the effect handles a change back and a closed ticket. Reason added to the plan.|
|B4|Nit|Fewer race tests in the dialogs|CONTEST|One table drives them. They prove the wiring in each dialog, which the hook test cannot see.|
|B5|Nit|Move hook details out of the plan|CONTEST|The readiness reviewers ask for these details.|
