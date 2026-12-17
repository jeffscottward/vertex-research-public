// Proposed paper/forward promotion plan for lib/long-calendar-spread-c (SPY multi-week long
// call calendar spread).
//
// Sources:
// - services/research/strategies/qc_ports/forms_other.py: CALENDAR_CONFIGS["C"]
//   (callCalendar on SPY, near 100d / min 80d, far 200d / min 160d, strikeDelta 0.30,
//   maxTermRatio 1.10, owner standing exit rule).
// - docs/vertex-rebuild/designs/vertex-calendar-spread-c-golive-wiring/plan.md (card
//   vertex-calendar-spread-c-golive-wiring).
//
// PAPER / FORWARD PROMOTION ONLY: approval fields stay null, status stays proposed, and
// scripts/golive/seed-plan.ts refuses to retire an approved plan in force when writing it.
// RECORDS ONLY: a plan row places no order and never arms live trading.
import type { GoLivePlanSeed } from "../../../packages/api/src/contracts/golive-drafts.ts";

export const CALENDAR_SPREAD_C_PAPER: GoLivePlanSeed = {
  approvalBasis: null,
  approvedBy: null,
  evidenceUrl: null,
  id: "calendar-spread-c-paper",
  limits: {
    maxPositions: 1,
    nameRiskCapPct: 2,
    openRiskCapPct: 2,
    positionRiskPct: 1,
  },
  name: "Long calendar spread C (paper promotion)",
  ownerMessageUrl: null,
  sleeves: [
    {
      anchorDelta: 0.3,
      budgetPct: 1,
      definitionNote:
        "SPY 100/200-day 0.30-delta long call calendar spread (lib/long-calendar-spread-c, far IV <= 1.10x near IV, owner standing exit rule); paper/forward promotion only.",
      definitionVariant: "as_studied",
      dteMin: 80,
      dteTarget: 100,
      farDteMin: 160,
      farDteTarget: 200,
      key: "calendar-spread-c",
      maxTermRatio: 1.1,
      name: "Long calendar spread C",
      runKey: "lib/long-calendar-spread-c",
      structure: "callCalendar",
      symbols: ["SPY"],
      widthSigma: 0,
    },
  ],
  status: "proposed",
};
