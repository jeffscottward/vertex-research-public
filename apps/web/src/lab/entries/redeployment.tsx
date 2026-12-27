"use client";

import {
  type DailyRedeploymentHoldingsOverlapOutput,
  type DailyRedeploymentLatestOutput,
  GOLIVE_EXIT_RULE,
} from "@darkfactory/api";

import type { DailyRedeploymentGateway } from "../../components/portal/daily-redeployment-client.ts";
import { DailyRedeploymentWorkspace } from "../../components/portal/daily-redeployment-workspace.tsx";
import type { LabEntry } from "../registry.ts";

type LabPosition = NonNullable<
  DailyRedeploymentLatestOutput["plan"]
>["positions"][number];

const LAB_STANDING_GATES: LabPosition["gates"] = [
  {
    detail: "putDebitVertical (2 defined-risk legs, zero shares)",
    id: "defined_risk_options_only",
    label: "Defined-risk options only",
    passed: true,
  },
  {
    detail: "0.75% NLV vs 2.0% cap",
    id: "max_loss_2pct_nlv",
    label: "Max loss <= 2% NLV",
    passed: true,
  },
  {
    detail: "0.75% NLV in SPY vs 2.0% <365 DTE cap",
    id: "premium_cap_per_name",
    label: "Per-name premium cap",
    passed: true,
  },
  {
    detail: "Long/debit option structure",
    id: "short_option_exclusions",
    label: "Options selling exclusions",
    passed: true,
  },
  {
    detail: "Standing exit rule active",
    id: "standing_exit_rule",
    label: "Standing options exit rule",
    passed: true,
  },
];

const bidAskGate = (
  status: "pass" | "blocked" | "not_live",
  detail: string
): LabPosition["gates"][number] => ({
  detail,
  id: "bid_ask_spread",
  label: "Bid/ask spread",
  passed: status === "pass",
  status,
});

const LAB_POSITION: LabPosition = {
  action: "rebalance",
  allGatesPassed: true,
  bucketId: "trend",
  bucketName: "Trend & index beta",
  contracts: 2,
  currentNlvPct: 0,
  deltaNlvPct: 0.75,
  dte: 45,
  executionMode: "manual_approval",
  exitRule: GOLIVE_EXIT_RULE,
  gateInputs: {
    earningsWithin7Days: false,
    existingOpenPremiumUsd: 0,
    qualityHoldPassed: true,
  },
  gates: [
    ...LAB_STANDING_GATES,
    bidAskGate("pass", "Demo: spread is 4% of the mid price"),
  ],
  greeks: {
    delta: -0.42,
    gamma: 0.01,
    ivAvg: 0.2,
    theta: 0.05,
    vega: 0.3,
  },
  isLeaps: false,
  legs: [
    {
      delta: -0.5,
      expiry: "2027-02-19",
      gamma: 0.015,
      iv: 0.21,
      optionType: "put",
      premium: 13.5,
      side: "long",
      strike: 720,
      theta: -0.1,
      vega: 0.4,
    },
    {
      delta: -0.29,
      expiry: "2027-02-19",
      gamma: 0.01,
      iv: 0.19,
      optionType: "put",
      premium: 9.0,
      side: "short",
      strike: 700,
      theta: -0.07,
      vega: 0.25,
    },
  ],
  maxLossNlvPct: 0.75,
  maxLossUsd: 900,
  maxProfitUsd: 3100,
  netDebitOrCreditUsd: -900,
  operatorNote: null,
  operatorPreference: "manual_pending",
  phaseId: "phase-open",
  phaseWindowLabel: "Next open",
  planDate: "2026-12-18",
  positionKey: "lab-spy-put-debit",
  preferenceUpdatedAt: null,
  preferenceUpdatedBy: null,
  rank: 1,
  rationale: "Demo defined-risk put debit spread (fake data)",
  spotPrice: 719,
  structure: "putDebitVertical",
  symbol: "SPY",
  targetNlvPct: 0.75,
};

const LAB_POSITIONS: readonly LabPosition[] = [
  LAB_POSITION,
  {
    ...LAB_POSITION,
    allGatesPassed: false,
    gates: [
      ...LAB_STANDING_GATES,
      bidAskGate("blocked", "Demo: ask is 3x the bid on the short leg"),
    ],
    positionKey: "lab-gld-put-debit",
    rank: 2,
    symbol: "GLD",
  },
  {
    ...LAB_POSITION,
    allGatesPassed: false,
    gates: [
      ...LAB_STANDING_GATES,
      bidAskGate("not_live", "Demo: quotes are from the previous close"),
    ],
    positionKey: "lab-iwm-put-debit",
    rank: 3,
    symbol: "IWM",
  },
];

const LAB_PLAN: DailyRedeploymentLatestOutput = {
  liveExecutionEnabled: false,
  plan: {
    blockedProposals: [
      {
        positionKey: "lab-eem-put-credit",
        reason: "Demo: the short leg has no bid (fake data)",
        structure: "putCreditVertical",
        symbol: "EEM",
      },
      {
        positionKey: "lab-gld-put-debit",
        reason: "Demo: ask is 3x the bid on the short leg",
        structure: "putDebitVertical",
        symbol: "GLD",
      },
    ],
    bottomVerdict: {
      reason: "Demo: 1 of 3 bottom signals confirmed (fake data)",
      verdict: "wait",
    },
    buckets: [
      {
        currentPct: 0,
        deltaPct: 1.5,
        id: "trend",
        name: "Trend & index beta",
        status: "underweight",
        targetPct: 1.5,
      },
    ],
    cashReservePct: 98.5,
    currentAtRiskPct: 0,
    generatedAt: "2026-12-18T05:00:00.000Z",
    marketNotes: [
      {
        claimCounts: {
          cannotCheck: 0,
          contradicted: 0,
          supported: 1,
          unverified: 1,
        },
        confidence: "medium",
        id: "lab-note-1",
        reviewBy: "2026-12-31",
        stance: "risk-off",
        theme: "Demo macro regime note (fake)",
      },
    ],
    nlvReferenceUsd: 360_000,
    nlvSource: "model_reference",
    phases: [
      {
        durationDays: 2,
        executionMode: "manual_approval",
        id: "phase-open",
        label: "Next open",
        startDayOffset: 0,
        triggerCondition: "Regular session open",
      },
    ],
    planDate: "2026-12-18",
    positions: [...LAB_POSITIONS],
    regimeSummary: "risk_off",
    reportUrls: { htmlUrl: null, pdfFilename: null },
    sourceMetadata: {
      generatorVersion: "1.0.0",
      optionChainAsOf: "2026-12-18T20:30:00Z",
      planId: "funded-lower-bar-pie",
      planVersion: 1,
      regimeAsOf: "2026-12-18T00:00:00Z",
      scheduledSlot: "2026-12-18T00:00:00 America/New_York",
    },
    summaryHeadline: "Demo midnight redeployment snapshot (fake data)",
    targetAtRiskPct: 1.5,
    updatedAt: "2026-12-18T05:00:00.000Z",
  },
  proposalOnly: true,
  recentDates: [
    {
      approvedCount: 0,
      autoEligibleCount: 0,
      generatedAt: "2026-12-18T05:00:00.000Z",
      passedGateCount: 1,
      planDate: "2026-12-18",
      positionCount: 3,
      regimeSummary: "risk_off",
      targetAtRiskPct: 1.5,
    },
  ],
  viewerReadOnly: false,
};

const findLabPosition = (positionKey: string): LabPosition => {
  const position = LAB_POSITIONS.find(
    (entry) => entry.positionKey === positionKey
  );
  if (position === undefined) throw new Error("Demo position not found");
  return position;
};

const LAB_OVERLAP: DailyRedeploymentHoldingsOverlapOutput = {
  asOf: "2026-12-18T15:00:00.000Z",
  holdings: {
    connected: true,
    dataAsOf: "2026-12-18T14:59:00.000Z",
    missingHistory: [
      { reason: "Only 41 daily returns; 60 needed", symbol: "DEMO" },
    ],
    names: 4,
    notCompared: 1,
    reason: null,
  },
  ideas: [
    {
      alreadyHeld: false,
      beta: { beta: 1, observations: 250, status: "estimate" },
      correlation: {
        comparedNames: 3,
        correlation: 0.87,
        heldSymbol: "QQQ",
        observations: 250,
        status: "estimate",
      },
      symbol: "SPY",
    },
    {
      alreadyHeld: true,
      beta: { beta: 0.12, observations: 248, status: "estimate" },
      correlation: {
        comparedNames: 3,
        correlation: 1,
        heldSymbol: "GLD",
        observations: 248,
        status: "estimate",
      },
      symbol: "GLD",
    },
    {
      alreadyHeld: false,
      beta: {
        reason:
          "IWM: History request deferred for IBKR pacing; reload in a minute",
        status: "no_estimate",
      },
      correlation: {
        reason:
          "IWM: History request deferred for IBKR pacing; reload in a minute",
        status: "no_estimate",
      },
      symbol: "IWM",
    },
  ],
  planDate: "2026-12-18",
};

export const labDailyRedeploymentGateway: DailyRedeploymentGateway = {
  holdingsOverlap: async () => LAB_OVERLAP,
  latest: async () => LAB_PLAN,
  setPreference: async (input) => ({
    liveExecutionEnabled: false,
    position: {
      ...findLabPosition(input.positionKey),
      operatorNote: input.note ?? null,
      operatorPreference: input.preference,
      preferenceUpdatedAt: "2026-12-18T06:00:00.000Z",
    },
    proposalOnly: true,
  }),
};

export const REDEPLOYMENT_LAB_ENTRIES: readonly LabEntry[] = [
  {
    group: "Portfolio",
    id: "redeployment",
    render: () => (
      <DailyRedeploymentWorkspace gateway={labDailyRedeploymentGateway} />
    ),
    route: "/redeployment",
    title: "Daily redeployment",
  },
];
