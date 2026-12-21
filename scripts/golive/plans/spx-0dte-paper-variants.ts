// Proposed paper/forward promotion plans for the approved SPX 0DTE variants from
// vertex-reel-dhn6hagl45 (owner decision: paper-only parallel variant testing,
// owner Discord message (private), 2026-12-21).
//
// Variants:
// - Variant A (Primary): spx-0dte-regime-switch-mrr075-paper
//     Edge 1 Calm-Day ATM Iron Butterfly (13:00 ET, MRR2 <= 0.75, +/-20-pt wings, ex-FOMC)
//     + Edge 2 Trend-Day Away-Side Credit Spread (10:30 ET 30m-ORB eff >= 0.45, 20D/20-pt, ex-FOMC)
//     Exit: 16:00 ET SPX European cash settlement (paper-only; zero assignment risk on SPX).
// - Variant A (Expanded): spx-0dte-regime-switch-mrr090-paper
//     Same regime-switch portfolio with Edge 1 MRR2 <= 0.90 threshold (16:00 ET cash settlement).
// - Variant B (Standalone): spx-0dte-edge2-standalone-1545-paper
//     Edge 2 Trend-Day Away-Side Credit Spread (10:30 ET 30m-ORB eff >= 0.45, 20D/20-pt, ex-FOMC)
//     Exit: 15:45 ET under the standing owner options exit rule (owner_standing_rule_v1).
//
// PAPER / FORWARD PROMOTION ONLY: approval fields stay null, status stays proposed, and
// scripts/golive/seed-plan.ts refuses to approve them or retire an approved plan in force.
// RECORDS ONLY: a plan row places no order and never arms live trading.
import type { GoLivePlanSeed } from "../../../packages/api/src/contracts/golive-drafts.ts";

export const SPX_0DTE_VARIANT_A_PRIMARY_PAPER: GoLivePlanSeed = {
  approvalBasis: null,
  approvedBy: null,
  evidenceUrl: null,
  id: "spx-0dte-regime-switch-mrr075-paper",
  limits: {
    maxPositions: 1,
    nameRiskCapPct: 2,
    openRiskCapPct: 2,
    positionRiskPct: 2,
  },
  name: "SPX 0DTE Regime-Switch Primary MRR2<=0.75 (paper promotion)",
  ownerMessageUrl: null,
  sleeves: [
    {
      anchorDelta: 0.5,
      budgetPct: 1,
      definitionNote:
        "Edge 1 Calm-Day SPX 0DTE ATM Iron Butterfly (13:00 ET, MRR2 <= 0.75, +/-20-pt wings, ex-FOMC, 16:00 ET European cash settlement; paper-only).",
      definitionVariant: "as_studied",
      dteMin: 0,
      dteTarget: 0,
      key: "edge1-calm-fly-mrr075",
      name: "Edge 1 Calm ATM Iron Butterfly (MRR2<=0.75)",
      runKey: "reel-dhn6hagl45/edge1-mrr075-fly20-cash1600",
      structure: "ironButterfly",
      symbols: ["SPX"],
      widthPoints: 20,
      widthSigma: 0,
    },
    {
      anchorDelta: 0.2,
      budgetPct: 0.5,
      definitionNote:
        "Edge 2 Bull Trend SPX 0DTE Put Credit Spread (10:30 ET 30m-ORB breakout, eff >= 0.45, 20D short / 20-pt wing, ex-FOMC, 16:00 ET cash settlement; paper-only).",
      definitionVariant: "as_studied",
      dteMin: 0,
      dteTarget: 0,
      key: "edge2-trend-bull-put",
      name: "Edge 2 Bull Trend Put Credit Spread",
      runKey: "reel-dhn6hagl45/edge2-orb30-20d-20w-cash1600",
      structure: "putCreditVertical",
      symbols: ["SPX"],
      widthPoints: 20,
      widthSigma: 0,
    },
    {
      anchorDelta: 0.2,
      budgetPct: 0.5,
      definitionNote:
        "Edge 2 Bear Trend SPX 0DTE Call Credit Spread (10:30 ET 30m-ORB breakdown, eff >= 0.45, 20D short / 20-pt wing, ex-FOMC, 16:00 ET cash settlement; paper-only).",
      definitionVariant: "as_studied",
      dteMin: 0,
      dteTarget: 0,
      key: "edge2-trend-bear-call",
      name: "Edge 2 Bear Trend Call Credit Spread",
      runKey: "reel-dhn6hagl45/edge2-orb30-20d-20w-cash1600",
      structure: "callCreditVertical",
      symbols: ["SPX"],
      widthPoints: 20,
      widthSigma: 0,
    },
  ],
  status: "proposed",
};

export const SPX_0DTE_VARIANT_A_MRR090_PAPER: GoLivePlanSeed = {
  approvalBasis: null,
  approvedBy: null,
  evidenceUrl: null,
  id: "spx-0dte-regime-switch-mrr090-paper",
  limits: {
    maxPositions: 1,
    nameRiskCapPct: 2,
    openRiskCapPct: 2,
    positionRiskPct: 2,
  },
  name: "SPX 0DTE Regime-Switch Expanded MRR2<=0.90 (paper promotion)",
  ownerMessageUrl: null,
  sleeves: [
    {
      anchorDelta: 0.5,
      budgetPct: 1,
      definitionNote:
        "Edge 1 Expanded Calm-Day SPX 0DTE ATM Iron Butterfly (13:00 ET, MRR2 <= 0.90, +/-20-pt wings, ex-FOMC, 16:00 ET European cash settlement; paper-only).",
      definitionVariant: "as_studied",
      dteMin: 0,
      dteTarget: 0,
      key: "edge1-calm-fly-mrr090",
      name: "Edge 1 Calm ATM Iron Butterfly (MRR2<=0.90)",
      runKey: "reel-dhn6hagl45/edge1-mrr090-fly20-cash1600",
      structure: "ironButterfly",
      symbols: ["SPX"],
      widthPoints: 20,
      widthSigma: 0,
    },
    {
      anchorDelta: 0.2,
      budgetPct: 0.5,
      definitionNote:
        "Edge 2 Bull Trend SPX 0DTE Put Credit Spread (10:30 ET 30m-ORB breakout, eff >= 0.45, 20D short / 20-pt wing, ex-FOMC, 16:00 ET cash settlement; paper-only).",
      definitionVariant: "as_studied",
      dteMin: 0,
      dteTarget: 0,
      key: "edge2-trend-bull-put",
      name: "Edge 2 Bull Trend Put Credit Spread",
      runKey: "reel-dhn6hagl45/edge2-orb30-20d-20w-cash1600",
      structure: "putCreditVertical",
      symbols: ["SPX"],
      widthPoints: 20,
      widthSigma: 0,
    },
    {
      anchorDelta: 0.2,
      budgetPct: 0.5,
      definitionNote:
        "Edge 2 Bear Trend SPX 0DTE Call Credit Spread (10:30 ET 30m-ORB breakdown, eff >= 0.45, 20D short / 20-pt wing, ex-FOMC, 16:00 ET cash settlement; paper-only).",
      definitionVariant: "as_studied",
      dteMin: 0,
      dteTarget: 0,
      key: "edge2-trend-bear-call",
      name: "Edge 2 Bear Trend Call Credit Spread",
      runKey: "reel-dhn6hagl45/edge2-orb30-20d-20w-cash1600",
      structure: "callCreditVertical",
      symbols: ["SPX"],
      widthPoints: 20,
      widthSigma: 0,
    },
  ],
  status: "proposed",
};

export const SPX_0DTE_VARIANT_B_EDGE2_1545_PAPER: GoLivePlanSeed = {
  approvalBasis: null,
  approvedBy: null,
  evidenceUrl: null,
  id: "spx-0dte-edge2-standalone-1545-paper",
  limits: {
    maxPositions: 1,
    nameRiskCapPct: 2,
    openRiskCapPct: 2,
    positionRiskPct: 2,
  },
  name: "SPX 0DTE Edge 2 Standalone 15:45 ET Exit (paper promotion)",
  ownerMessageUrl: null,
  sleeves: [
    {
      anchorDelta: 0.2,
      budgetPct: 1,
      definitionNote:
        "Edge 2 Standalone Bull Trend SPX 0DTE Put Credit Spread (10:30 ET 30m-ORB breakout, eff >= 0.45, 20D short / 20-pt wing, ex-FOMC, 15:45 ET standing exit; paper-only).",
      definitionVariant: "as_studied",
      dteMin: 0,
      dteTarget: 0,
      key: "edge2-trend-bull-put",
      name: "Edge 2 Bull Trend Put Credit Spread (15:45 ET)",
      runKey: "reel-dhn6hagl45/edge2-orb30-20d-20w-close1545",
      structure: "putCreditVertical",
      symbols: ["SPX"],
      widthPoints: 20,
      widthSigma: 0,
    },
    {
      anchorDelta: 0.2,
      budgetPct: 1,
      definitionNote:
        "Edge 2 Standalone Bear Trend SPX 0DTE Call Credit Spread (10:30 ET 30m-ORB breakdown, eff >= 0.45, 20D short / 20-pt wing, ex-FOMC, 15:45 ET standing exit; paper-only).",
      definitionVariant: "as_studied",
      dteMin: 0,
      dteTarget: 0,
      key: "edge2-trend-bear-call",
      name: "Edge 2 Bear Trend Call Credit Spread (15:45 ET)",
      runKey: "reel-dhn6hagl45/edge2-orb30-20d-20w-close1545",
      structure: "callCreditVertical",
      symbols: ["SPX"],
      widthPoints: 20,
      widthSigma: 0,
    },
  ],
  status: "proposed",
};
