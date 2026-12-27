# EGM Goldfish review report: order ticket market checks

![Before and after (MOCK)](before-after.png)

- **Target:** `docs/vertex-rebuild/designs/vertex-order-ticket-market-checks/design.md`
- **Mode:** consolidated report with all rubrics (standing owner choice), 4 fresh-context reviewers: zoom-out and inventive
  catalyst; comprehension (document alone); design critic, structural and style; implementation readiness and codebase
  details.
- **Resolution:** auto accept (standing owner choice). Every PROPOSE FIX is applied to `design.md`.

|Tag|Count (merged duplicates)|
|---|---|
|PROPOSE FIX|38|
|CONTEST|4|
|DECLINE|1|
|ESCALATE|0|

## Blockers, all fixed

|Finding|Fix|
|---|---|
|A press on a suggestion could leave an old review active, so the old price would be sent|A press does what typing does: it clears the review. Buttons are hidden during a review|
|The combo net ignored leg ratios, and the band of each leg was not defined|Formula with sign and ratio; each leg's step is taken at its ask|
|The contract and port types were not defined|Schemas in `packages/api/src/contracts/order-market.ts`; every unknown value has a reason code|
|No alternatives section|Added|

## Majors, fixed

- Tick 49 is not proved for any value in a snapshot. The text says so, and a read-only probe gates the web deploy.
- A missing tick 49 no longer removes good stock quotes.
- Price steps are read without the option chain lock and stay in the answer when the live part fails.
- The halt status is read again when the review opens.
- A typed combo price gets no note: exchanges take finer net prices than the legs, so most notes would be false.
- The note also covers prices that the dialogs fill in, and the nearest valid prices are buttons.
- The middle of a wide market is not suggested (same rule as the go-live drafts).
- The trading class is fixed and more than one contract match is unknown.
- Reads release the database slot; the simulated mode text says that market data is still read.
- Browser age, component state, late answers, times outside the session and the risks are specified.

## Contested or declined

|Finding|Tag|Reason|
|---|---|---|
|Probe tick 49 before building|CONTEST|This job has no access to the live gateway. The probe is a step between the two deploys, and missing data is shown as unknown|
|Let a ticket check run between two option chain waves|CONTEST|It changes the chain path that is live today. Price steps no longer wait for the lock; a busy live part can be asked again|
|Reuse `isTickAligned` from `packages/shared`|CONTEST|It takes decimal strings and gives no nearest price; the new functions need whole units for rounding anyway|
|Leave names and delays out of the design|CONTEST|The implementation readiness review asked for them; they are kept where they decide behavior|
|Follow the 15-minute "no permission" pause of the option chain|DECLINE|The checks run only when the owner opens a ticket, at most 30 per minute; the reason is shown|
