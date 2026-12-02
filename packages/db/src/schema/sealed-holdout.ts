// What: domain constants and types for the one-shot Sealed Final Holdout ledger
// (`sealed_holdout_ledger`). A strategy or ledger task gets at most one sealed final
// holdout window; once consumed and completed (or abandoned), holdout re-testing is
// permanently blocked at both the database and API layers.
// Research only: nothing here places, changes or cancels an order, or authorizes a trade.
// Used by: packages/db/src/schema/index.ts, packages/db/src/server/sealed-holdout.ts,
// packages/api/src/contracts/sealed-holdout.ts.
// See: docs/sealed-holdout-guard.md.

export const SEALED_HOLDOUT_SCOPES = ["strategy", "task"] as const;
export type SealedHoldoutScope = (typeof SEALED_HOLDOUT_SCOPES)[number];

export const SEALED_HOLDOUT_STATUSES = [
  "sealed",
  "consumed",
  "completed",
] as const;
export type SealedHoldoutStatus = (typeof SEALED_HOLDOUT_STATUSES)[number];

export const SEALED_HOLDOUT_VERDICTS = [
  "passed",
  "failed",
  "inconclusive",
  "abandoned",
] as const;
export type SealedHoldoutVerdict = (typeof SEALED_HOLDOUT_VERDICTS)[number];

export const SEALED_HOLDOUT_RESULT_VERDICTS = [
  "passed",
  "failed",
  "inconclusive",
] as const;
export type SealedHoldoutResultVerdict =
  (typeof SEALED_HOLDOUT_RESULT_VERDICTS)[number];

export const SEALED_HOLDOUT_INSTRUMENTS_MAX = 500;
export const SEALED_HOLDOUT_DATA_SOURCE_MAX = 300;
export const SEALED_HOLDOUT_ACTOR_MAX = 200;
export const SEALED_HOLDOUT_NOTES_MAX = 2000;
export const SEALED_HOLDOUT_LIST_MAX = 200;
