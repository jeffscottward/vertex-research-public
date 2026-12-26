// @vitest-environment jsdom
import type {
  ApiClient,
  DailyRedeploymentLatestOutput,
  DailyRedeploymentPlanOutput,
  DailyRedeploymentPositionOutput,
} from "@darkfactory/api";
import { GOLIVE_EXIT_RULE } from "@darkfactory/api";
import { act, type ReactElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";

import {
  createBrowserDailyRedeploymentGateway,
  createDailyRedeploymentGateway,
  type DailyRedeploymentGateway,
} from "./daily-redeployment-client.ts";
import {
  applyUpdatedRedeploymentPosition,
  DailyRedeploymentWorkspace,
} from "./daily-redeployment-workspace.tsx";

const testGlobal: typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean } =
  globalThis;
const roots: Root[] = [];
beforeAll(() => {
  testGlobal.IS_REACT_ACT_ENVIRONMENT = true;
});
afterEach(async () => {
  for (const root of roots.splice(0)) {
    await act(async () => root.unmount());
  }
  document.body.replaceChildren();
});

const render = async (element: ReactElement) => {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  roots.push(root);
  await act(async () => root.render(element));
  return container;
};

const flush = async () => {
  await act(async () => {
    await Promise.resolve();
  });
};

const samplePosition = (
  overrides: Partial<DailyRedeploymentPositionOutput> = {}
): DailyRedeploymentPositionOutput => ({
  action: "open",
  allGatesPassed: true,
  bucketId: "trend",
  bucketName: "Trend & index beta",
  contracts: 3,
  currentNlvPct: 0,
  deltaNlvPct: 0.5,
  dte: 45,
  executionMode: "manual_approval",
  exitRule: GOLIVE_EXIT_RULE,
  gateInputs: {
    earningsWithin7Days: false,
    existingOpenPremiumUsd: 0,
    qualityHoldPassed: true,
  },
  gates: [
    {
      detail: "callDebitVertical (2 defined-risk option legs, zero shares)",
      id: "defined_risk_options_only",
      label: "Defined-risk options only",
      passed: true,
    },
    {
      detail: "0.50% NLV vs 2.0% cap",
      id: "max_loss_2pct_nlv",
      label: "Max loss <= 2% NLV",
      passed: true,
    },
    {
      detail: "0.50% NLV in SPY vs 2.0% <365 DTE cap",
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
  ],
  greeks: {
    delta: 0.66,
    gamma: 0.015,
    ivAvg: 0.2,
    theta: -0.12,
    vega: 0.36,
  },
  isLeaps: false,
  legs: [
    {
      delta: 0.52,
      expiry: "2027-02-01",
      gamma: 0.02,
      iv: 0.21,
      optionType: "call",
      premium: 14,
      side: "long",
      strike: 700,
      theta: -0.14,
      vega: 0.4,
    },
    {
      delta: 0.3,
      expiry: "2027-02-01",
      gamma: 0.015,
      iv: 0.19,
      optionType: "call",
      premium: 8,
      side: "short",
      strike: 720,
      theta: -0.1,
      vega: 0.3,
    },
  ],
  maxLossNlvPct: 0.5,
  maxLossUsd: 1800,
  maxProfitUsd: 4200,
  netDebitOrCreditUsd: -1800,
  operatorNote: null,
  operatorPreference: "manual_pending",
  phaseId: "phase-open",
  phaseWindowLabel: "Next open",
  planDate: "2026-12-18",
  positionKey: "spy-trend-call-debit",
  preferenceUpdatedAt: null,
  preferenceUpdatedBy: null,
  rank: 1,
  rationale: "Core index trend defined-risk spread",
  spotPrice: 710,
  structure: "callDebitVertical",
  symbol: "SPY",
  targetNlvPct: 0.5,
  ...overrides,
});

const samplePlan = (
  overrides: Partial<DailyRedeploymentPlanOutput> = {}
): DailyRedeploymentPlanOutput => ({
  blockedProposals: [],
  bottomVerdict: null,
  buckets: [
    {
      currentPct: 1,
      deltaPct: 1,
      id: "trend",
      name: "Trend & index beta",
      status: "underweight",
      targetPct: 2,
    },
    {
      currentPct: 0,
      deltaPct: 0,
      id: "dip",
      name: "Dip buying",
      status: "paused",
      targetPct: 0,
    },
    {
      currentPct: 1,
      deltaPct: -0.5,
      id: "premium",
      name: "Option premium",
      status: "overweight",
      targetPct: 0.5,
    },
  ],
  cashReservePct: 96,
  currentAtRiskPct: 2,
  generatedAt: "2026-12-18T05:00:00.000Z",
  marketNotes: [
    {
      claimCounts: {
        cannotCheck: 0,
        contradicted: 0,
        supported: 1,
        unverified: 2,
      },
      confidence: "medium",
      id: "note-1",
      reviewBy: "2026-12-31",
      stance: "risk-off",
      theme: "Fed hike pressure",
    },
    {
      claimCounts: {
        cannotCheck: 1,
        contradicted: 0,
        supported: 0,
        unverified: 0,
      },
      confidence: "low",
      id: "note-2",
      reviewBy: null,
      stance: "neutral",
      theme: "Aerospace rotation",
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
    {
      durationDays: 1,
      executionMode: "auto_eligible_intraday",
      id: "phase-0dte",
      label: "Intraday 0DTE window",
      startDayOffset: 1,
      triggerCondition: "Morning volatility filter",
    },
    {
      durationDays: 3,
      executionMode: "manual_approval",
      id: "phase-empty",
      label: "Conditional dip window",
      startDayOffset: 4,
      triggerCondition: "Breadth thrust confirmation",
    },
  ],
  planDate: "2026-12-18",
  positions: [
    samplePosition(),
    samplePosition({
      action: "rebalance",
      contracts: 1,
      currentNlvPct: 0.5,
      deltaNlvPct: -0.2,
      dte: 0,
      executionMode: "auto_eligible_intraday",
      operatorNote: "Existing auto note",
      operatorPreference: "auto_rebalance_eligible",
      phaseId: "phase-0dte",
      phaseWindowLabel: "Intraday 0DTE window",
      positionKey: "spy-0dte-auto",
      preferenceUpdatedAt: "2026-12-18T06:00:00.000Z",
      preferenceUpdatedBy: "user-1",
      rank: 2,
      targetNlvPct: 0.3,
    }),
    samplePosition({
      allGatesPassed: false,
      contracts: null,
      dte: 400,
      gates: [
        {
          detail: "longCall",
          id: "defined_risk_options_only",
          label: "Defined-risk options only",
          passed: true,
        },
        {
          detail: "2.5% NLV > 2.0% cap",
          id: "max_loss_2pct_nlv",
          label: "Max loss <= 2% NLV",
          passed: false,
        },
        {
          detail: "ok",
          id: "premium_cap_per_name",
          label: "Per-name premium cap",
          passed: true,
        },
        {
          detail: "ok",
          id: "short_option_exclusions",
          label: "Options selling exclusions",
          passed: true,
        },
        {
          detail: "ok",
          id: "standing_exit_rule",
          label: "Standing options exit rule",
          passed: true,
        },
      ],
      greeks: {
        delta: null,
        gamma: null,
        ivAvg: null,
        theta: null,
        vega: null,
      },
      isLeaps: true,
      legs: [
        {
          delta: null,
          expiry: "2028-01-21",
          gamma: null,
          iv: null,
          optionType: "put",
          premium: 900,
          side: "long",
          strike: 680,
          theta: null,
          vega: null,
        },
      ],
      maxLossNlvPct: 2.5,
      maxLossUsd: null,
      maxProfitUsd: null,
      positionKey: "qqq-blocked-leaps",
      rank: 3,
      structure: "longPut",
      symbol: "QQQ",
    }),
  ],
  regimeSummary: "risk_off",
  reportUrls: {
    htmlUrl: "https://omarchy-rig.example-tailnet.ts.net/reports/daily/",
    pdfFilename: "vertex-daily-redeployment-2026-12-18.pdf",
  },
  sourceMetadata: {
    generatorVersion: "1.0.0",
    optionChainAsOf: "2026-12-18T20:30:00Z",
    planId: "funded-lower-bar-pie",
    planVersion: 1,
    regimeAsOf: "2026-12-18T00:00:00Z",
    scheduledSlot: "2026-12-18T00:00:00-05:00",
  },
  summaryHeadline: "Defensive risk-off redeployment plan",
  targetAtRiskPct: 4,
  updatedAt: "2026-12-18T05:00:00.000Z",
  ...overrides,
});

const sampleResponse = (
  plan: DailyRedeploymentPlanOutput | null,
  viewerReadOnly = false
): DailyRedeploymentLatestOutput => ({
  liveExecutionEnabled: false,
  plan,
  proposalOnly: true,
  recentDates:
    plan === null
      ? []
      : [
          {
            approvedCount: 0,
            autoEligibleCount: 1,
            generatedAt: plan.generatedAt,
            passedGateCount: 2,
            planDate: plan.planDate,
            positionCount: plan.positions.length,
            regimeSummary: plan.regimeSummary,
            targetAtRiskPct: plan.targetAtRiskPct,
          },
          {
            approvedCount: 1,
            autoEligibleCount: 0,
            generatedAt: "2026-12-17T05:00:00.000Z",
            passedGateCount: 1,
            planDate:
              plan.planDate === "2026-12-17" ? "2026-12-18" : "2026-12-17",
            positionCount: 1,
            regimeSummary: "mixed",
            targetAtRiskPct: 3,
          },
        ],
  viewerReadOnly,
});

describe("daily-redeployment-client", () => {
  it("delegates latest, holdingsOverlap and setPreference through ApiClient", async () => {
    const latest = vi.fn().mockResolvedValue(sampleResponse(null));
    const setPreference = vi.fn().mockResolvedValue({
      liveExecutionEnabled: false,
      position: samplePosition(),
      proposalOnly: true,
    });
    const holdingsOverlap = vi.fn();
    const fakeClient = {
      dailyRedeployment: { holdingsOverlap, latest, setPreference },
    } as unknown as ApiClient;

    const gw = createDailyRedeploymentGateway(fakeClient);
    await gw.latest();
    await gw.latest("2026-12-18");
    await gw.setPreference({
      planDate: "2026-12-18",
      positionKey: "spy-trend-call-debit",
      preference: "approved_proposal",
    });

    expect(latest).toHaveBeenNthCalledWith(1, {});
    expect(latest).toHaveBeenNthCalledWith(2, { planDate: "2026-12-18" });
    expect(setPreference).toHaveBeenCalledTimes(1);
    await gw.holdingsOverlap("2026-12-18");
    expect(holdingsOverlap).toHaveBeenCalledExactlyOnceWith({
      planDate: "2026-12-18",
    });
  });

  it("constructs lazy browser gateway and forwards requests via fetch", async () => {
    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ json: sampleResponse(null) }), {
          headers: { "content-type": "application/json" },
          status: 200,
        })
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            json: {
              liveExecutionEnabled: false,
              position: samplePosition(),
              proposalOnly: true,
            },
          }),
          {
            headers: { "content-type": "application/json" },
            status: 200,
          }
        )
      );
    try {
      const browserGw = createBrowserDailyRedeploymentGateway();
      const latest = await browserGw.latest();
      expect(latest.proposalOnly).toBe(true);
      const updated = await browserGw.setPreference({
        planDate: "2026-12-18",
        positionKey: "spy-trend-call-debit",
        preference: "skipped",
      });
      expect(updated.proposalOnly).toBe(true);
      expect(fetchSpy).toHaveBeenCalledTimes(2);
      fetchSpy.mockResolvedValueOnce(
        new Response("{}", {
          headers: { "content-type": "application/json" },
          status: 503,
        })
      );
      await expect(browserGw.holdingsOverlap("2026-12-18")).rejects.toThrow();
    } finally {
      fetchSpy.mockRestore();
    }
  });
});

const withBidAskGate = (
  status: "pass" | "blocked" | "not_live",
  detail: string,
  rank: number
): DailyRedeploymentPositionOutput =>
  samplePosition({
    allGatesPassed: status === "pass",
    gates: [
      ...samplePosition().gates,
      {
        detail,
        id: "bid_ask_spread",
        label: "Bid/ask spread",
        passed: status === "pass",
        status,
      },
    ],
    positionKey: `spy-${status}`,
    rank,
  });

describe("bid/ask check, blocked list, and bottom verdict", () => {
  const renderPlan = async (plan: DailyRedeploymentPlanOutput) => {
    const container = await render(
      <DailyRedeploymentWorkspace
        gateway={{
          holdingsOverlap: vi.fn().mockRejectedValue(new Error("not loaded")),
          latest: vi.fn().mockResolvedValue(sampleResponse(plan)),
          setPreference: vi.fn(),
        }}
      />
    );
    await flush();
    return container;
  };

  it("renders pass, blocked with its reason, and quotes not live", async () => {
    const container = await renderPlan(
      samplePlan({
        positions: [
          withBidAskGate("pass", "Spread 4% of mid", 1),
          withBidAskGate("blocked", "Short leg has no bid", 2),
          withBidAskGate("not_live", "Market closed at 16:00 ET", 3),
        ],
      })
    );
    const rows = [...container.querySelectorAll("tbody tr")];
    expect(rows.map((row) => row.children[7]?.textContent)).toEqual([
      "Pass (6/6)",
      "Blocked",
      "Quotes not live",
    ]);
    expect(container.textContent).toContain("1 / 3 pass");
    expect(container.textContent).toContain("1 with quotes not live");

    const expected = [
      ["Bid/ask spread: Pass", "Spread 4% of mid"],
      ["Bid/ask spread: Blocked", "Short leg has no bid"],
      ["Bid/ask spread: Quotes not live", "Market closed at 16:00 ET"],
    ] as const;
    for (const [index, [verdict, detail]] of expected.entries()) {
      await act(async () => {
        rows[index]?.querySelector("button")?.click();
      });
      const drawer = container.querySelector('[role="dialog"]');
      expect(drawer?.textContent).toContain(verdict);
      expect(drawer?.textContent).toContain(detail);
      const approve = [...(drawer?.querySelectorAll("button") ?? [])].find(
        (button) => button.textContent?.includes("Approve proposal")
      );
      expect(approve?.disabled).toBe(index !== 0);
      await act(async () => {
        window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
      });
    }
  });

  it.each([
    { heading: "WAIT", verdict: "wait" },
    { heading: "CONFIRMED BOTTOM", verdict: "confirmed_bottom" },
  ] as const)(
    "shows $heading with its reason and the blocked list",
    async ({ heading, verdict }) => {
      const container = await renderPlan(
        samplePlan({
          blockedProposals: [
            {
              positionKey: "eem-put-credit",
              reason: "Ask is 3x the bid",
              structure: "putCreditVertical",
              symbol: "EEM",
            },
          ],
          bottomVerdict: { reason: "Signal summary", verdict },
        })
      );
      const banner = container.querySelector('[aria-label="Bottom verdict"]');
      expect(banner?.firstElementChild?.textContent).toBe(heading);
      expect(banner?.textContent).toContain("Signal summary");
      expect(
        container.querySelector('[aria-labelledby="redeploy-blocked-title"]')
          ?.textContent
      ).toBe(
        "Blocked by the bid/ask check (1)EEM · putCreditVerticalAsk is 3x the bid"
      );
    }
  );

  it("shows a plan without the new fields as five gates and no banner or blocked list", async () => {
    const container = await renderPlan(samplePlan());
    expect(container.textContent).toContain("Pass (5/5)");
    expect(container.textContent).not.toContain("quotes not live");
    expect(container.querySelector('[aria-label="Bottom verdict"]')).toBeNull();
    expect(container.textContent).not.toContain("Blocked by the bid/ask check");
  });
});

describe("DailyRedeploymentWorkspace", () => {
  it("renders plan, charts, table, opens payoff drawer, saves preference, and switches dates", async () => {
    const plan = samplePlan();
    const updatedPos = samplePosition({
      operatorNote: "Approved note",
      operatorPreference: "approved_proposal",
      preferenceUpdatedAt: "2026-12-18T07:00:00.000Z",
      preferenceUpdatedBy: "user-1",
    });
    const gateway: DailyRedeploymentGateway = {
      holdingsOverlap: vi.fn().mockRejectedValue(new Error("not loaded")),
      latest: vi.fn().mockResolvedValue(sampleResponse(plan)),
      setPreference: vi.fn().mockResolvedValue({
        liveExecutionEnabled: false,
        position: updatedPos,
        proposalOnly: true,
      }),
    };

    const container = await render(
      <DailyRedeploymentWorkspace gateway={gateway} />
    );
    await flush();

    expect(container.textContent).toContain("Daily redeployment");
    expect(container.textContent).toContain(
      "Daily 24/7 defined-risk options rebalancing plan (15:45 ET)"
    );
    expect(container.textContent).toContain("Defensive risk-off redeployment");
    expect(container.textContent).toContain("Target risk allocation");
    expect(container.textContent).toContain("Phased deployment timeline");
    expect(container.textContent).toContain("Active Market Notes context (2)");

    // Open detail drawer on first position
    const inspectButtons = [...container.querySelectorAll("button")].filter(
      (btn) => btn.textContent?.includes("Inspect payoff")
    );
    expect(inspectButtons).toHaveLength(3);

    await act(async () => {
      inspectButtons[0]?.click();
    });

    expect(
      container.querySelector('[data-testid="redeployment-detail-drawer"]')
    ).not.toBeNull();
    expect(
      container.querySelector('[data-testid="option-payoff-chart"]')
    ).not.toBeNull();

    // Select Approve proposal, type note, and save
    const approveBtn = [...container.querySelectorAll("button")].find((btn) =>
      btn.textContent?.includes("Approve proposal")
    );
    await act(async () => {
      approveBtn?.click();
    });

    const noteInput = container.querySelector(
      'input[type="text"]'
    ) as HTMLInputElement;
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(
        HTMLInputElement.prototype,
        "value"
      )?.set;
      setter?.call(noteInput, "Approved note");
      noteInput.dispatchEvent(new Event("input", { bubbles: true }));
    });

    const saveBtn = [...container.querySelectorAll("button")].find((btn) =>
      btn.textContent?.includes("Save preference")
    );
    await act(async () => {
      saveBtn?.click();
    });
    await flush();

    expect(gateway.setPreference).toHaveBeenCalledWith({
      note: "Approved note",
      planDate: "2026-12-18",
      positionKey: "spy-trend-call-debit",
      preference: "approved_proposal",
    });
    expect(container.textContent).toContain("Approved proposal");

    // Close drawer via Escape key
    await act(async () => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter" }));
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    });
    expect(
      container.querySelector('[data-testid="redeployment-detail-drawer"]')
    ).toBeNull();

    // Open drawer on 3rd position (blocked LEAPS longPut with no breakeven, contracts=null, null Greeks)
    await act(async () => {
      inspectButtons[2]?.click();
    });
    expect(container.textContent).toContain("Breakeven: None");
    expect(container.textContent).toContain(
      "Per-contract preview (contracts redacted)"
    );
    expect(container.textContent).toContain("Not reported");
    expect(container.textContent).toContain("Redacted");

    // Close drawer via Close button
    const closeBtn = container.querySelector(
      'button[aria-label="Close position detail"]'
    ) as HTMLButtonElement;
    await act(async () => {
      closeBtn.click();
    });
    expect(
      container.querySelector('[data-testid="redeployment-detail-drawer"]')
    ).toBeNull();

    // Open drawer on 2nd position with null activeElement (tests non-HTMLElement focus guard)
    const activeElSpy = vi
      .spyOn(document, "activeElement", "get")
      .mockReturnValue(null);
    await act(async () => {
      inspectButtons[1]?.click();
    });
    activeElSpy.mockRestore();
    expect(container.textContent).toContain("1 contract");

    // Change plan date -> closes drawer and calls gateway.latest with new date
    const select = container.querySelector("select") as HTMLSelectElement;
    await act(async () => {
      select.value = "2026-12-17";
      select.dispatchEvent(new Event("change", { bubbles: true }));
    });
    await flush();
    expect(gateway.latest).toHaveBeenCalledWith("2026-12-17");
    expect(
      container.querySelector('[data-testid="redeployment-detail-drawer"]')
    ).toBeNull();
  });

  it("handles empty snapshot, zero-bucket/zero-phase/zero-position/zero-note fallbacks, configured NLV, and redacted NLV", async () => {
    const emptyGw: DailyRedeploymentGateway = {
      holdingsOverlap: vi.fn().mockRejectedValue(new Error("not loaded")),
      latest: vi.fn().mockResolvedValue(sampleResponse(null)),
      setPreference: vi.fn(),
    };
    const emptyContainer = await render(
      <DailyRedeploymentWorkspace gateway={emptyGw} />
    );
    await flush();
    expect(emptyContainer.textContent).toContain(
      "No daily redeployment snapshot stored yet"
    );
    expect(emptyContainer.textContent).toContain(
      "Run the daily 15:45 ET generator"
    );

    // Date list present while selected date has no snapshot
    const missingDateGw: DailyRedeploymentGateway = {
      holdingsOverlap: vi.fn().mockRejectedValue(new Error("not loaded")),
      latest: vi.fn().mockResolvedValue({
        ...sampleResponse(samplePlan()),
        plan: null,
      }),
      setPreference: vi.fn(),
    };
    const missingDateContainer = await render(
      <DailyRedeploymentWorkspace gateway={missingDateGw} />
    );
    await flush();
    expect(missingDateContainer.textContent).toContain(
      "No daily redeployment snapshot stored yet"
    );

    // Default browser gateway prop + longCall Unlimited profit + contracts===0 preview check
    const longCallPlan = samplePlan({
      positions: [
        samplePosition({
          contracts: 0,
          legs: [samplePosition().legs[0]!],
          maxProfitUsd: null,
          positionKey: "spy-long-call",
          structure: "longCall",
        }),
        samplePosition({
          contracts: 1,
          legs: [samplePosition().legs[0]!],
          maxProfitUsd: null,
          positionKey: "spy-long-call-live",
          rank: 2,
          structure: "longCall",
        }),
      ],
    });
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(JSON.stringify({ json: sampleResponse(longCallPlan) }), {
        headers: { "content-type": "application/json" },
        status: 200,
      })
    );
    try {
      const defaultContainer = await render(<DailyRedeploymentWorkspace />);
      await flush();
      const btns = [...defaultContainer.querySelectorAll("button")].filter(
        (b) => b.textContent?.includes("Inspect payoff")
      );
      await act(async () => {
        btns[0]?.click();
      });
      expect(defaultContainer.textContent).toContain("Unlimited");
      expect(defaultContainer.textContent).toContain(
        "0 staged (per-contract preview)"
      );
      const closeBtn = defaultContainer.querySelector(
        'button[aria-label="Close position detail"]'
      ) as HTMLButtonElement;
      await act(async () => {
        closeBtn.click();
      });
      await act(async () => {
        btns[1]?.click();
      });
      expect(defaultContainer.textContent).toContain("Unlimited");
      expect(defaultContainer.textContent).toContain("1 contract");
    } finally {
      fetchSpy.mockRestore();
    }
  });

  it("ignores stale out-of-order async date responses and guards applyUpdatedRedeploymentPosition", async () => {
    // Pure helper guards
    const pos = samplePosition({ operatorPreference: "approved_proposal" });
    expect(applyUpdatedRedeploymentPosition(null, pos)).toBeNull();
    const otherDateResp = sampleResponse(
      samplePlan({ planDate: "2026-12-17" })
    );
    expect(applyUpdatedRedeploymentPosition(otherDateResp, pos)).toBe(
      otherDateResp
    );
    const sameDateResp = sampleResponse(samplePlan({ planDate: "2026-12-18" }));
    const applied = applyUpdatedRedeploymentPosition(sameDateResp, pos);
    expect(applied?.plan?.positions[0]?.operatorPreference).toBe(
      "approved_proposal"
    );

    // Out-of-order async loadPlan race (first resolves after second; third rejects after fourth)
    let resolveFirst!: (value: DailyRedeploymentLatestOutput) => void;
    let rejectThird!: (reason: unknown) => void;
    const latestMock = vi
      .fn()
      .mockImplementationOnce(
        () =>
          new Promise<DailyRedeploymentLatestOutput>((resolve) => {
            resolveFirst = resolve;
          })
      )
      .mockResolvedValueOnce(
        sampleResponse(
          samplePlan({
            planDate: "2026-12-17",
            summaryHeadline: "Newer selection wins",
          })
        )
      )
      .mockImplementationOnce(
        () =>
          new Promise<DailyRedeploymentLatestOutput>((_resolve, reject) => {
            rejectThird = reject;
          })
      )
      .mockResolvedValueOnce(
        sampleResponse(
          samplePlan({
            planDate: "2026-12-18",
            summaryHeadline: "Latest survives stale error",
          })
        )
      );

    const raceGw: DailyRedeploymentGateway = {
      holdingsOverlap: vi.fn().mockRejectedValue(new Error("not loaded")),
      latest: latestMock,
      setPreference: vi.fn(),
    };
    const container = await render(
      <DailyRedeploymentWorkspace gateway={raceGw} />
    );
    // Resolve first cleanly so select renders, then trigger two rapid changes
    await act(async () => {
      resolveFirst(
        sampleResponse(
          samplePlan({ planDate: "2026-12-18", summaryHeadline: "Initial" })
        )
      );
      await Promise.resolve();
    });
    const select = container.querySelector("select") as HTMLSelectElement;
    // Switch to 2026-12-17 (call 2 resolves immediately), then switch to 2026-12-18 (call 3 pending), then 2026-12-17 (call 4 resolves)
    await act(async () => {
      select.value = "2026-12-17";
      select.dispatchEvent(new Event("change", { bubbles: true }));
      await Promise.resolve();
    });
    expect(container.textContent).toContain("Newer selection wins");

    await act(async () => {
      select.value = "2026-12-18";
      select.dispatchEvent(new Event("change", { bubbles: true }));
    });
    await act(async () => {
      select.value = "2026-12-17";
      select.dispatchEvent(new Event("change", { bubbles: true }));
      await Promise.resolve();
    });
    await act(async () => {
      rejectThird(new Error("Stale failure ignored"));
      await Promise.resolve();
    });
    expect(container.textContent).toContain("Latest survives stale error");
    expect(container.textContent).not.toContain("Stale failure ignored");

    // Also cover stale success resolving after newer request
    let resolveStaleSuccess!: (value: DailyRedeploymentLatestOutput) => void;
    const latestMock2 = vi
      .fn()
      .mockResolvedValueOnce(sampleResponse(samplePlan()))
      .mockImplementationOnce(
        () =>
          new Promise<DailyRedeploymentLatestOutput>((resolve) => {
            resolveStaleSuccess = resolve;
          })
      )
      .mockResolvedValueOnce(
        sampleResponse(
          samplePlan({
            planDate: "2026-12-18",
            summaryHeadline: "Fresh wins over stale success",
          })
        )
      );
    const container2 = await render(
      <DailyRedeploymentWorkspace
        gateway={{
          holdingsOverlap: vi.fn().mockRejectedValue(new Error("not loaded")),
          latest: latestMock2,
          setPreference: vi.fn(),
        }}
      />
    );
    await flush();
    const sel2 = container2.querySelector("select") as HTMLSelectElement;
    await act(async () => {
      sel2.value = "2026-12-17";
      sel2.dispatchEvent(new Event("change", { bubbles: true }));
    });
    await act(async () => {
      sel2.value = "2026-12-18";
      sel2.dispatchEvent(new Event("change", { bubbles: true }));
      await Promise.resolve();
    });
    await act(async () => {
      resolveStaleSuccess(
        sampleResponse(
          samplePlan({
            planDate: "2026-12-17",
            summaryHeadline: "Stale should not render",
          })
        )
      );
      await Promise.resolve();
    });
    expect(container2.textContent).toContain("Fresh wins over stale success");
    expect(container2.textContent).not.toContain("Stale should not render");

    const zeroPlan = samplePlan({
      buckets: [],
      marketNotes: [],
      nlvReferenceUsd: null,
      nlvSource: "configured_reference",
      phases: [],
      positions: [],
    });
    const zeroGw: DailyRedeploymentGateway = {
      holdingsOverlap: vi.fn().mockRejectedValue(new Error("not loaded")),
      latest: vi.fn().mockResolvedValue(sampleResponse(zeroPlan, true)),
      setPreference: vi.fn(),
    };
    const zeroContainer = await render(
      <DailyRedeploymentWorkspace gateway={zeroGw} />
    );
    await flush();
    expect(zeroContainer.textContent).toContain("Redacted");
    expect(zeroContainer.textContent).toContain("Configured reference");
    expect(zeroContainer.textContent).toContain("100% cash reserve");
    expect(zeroContainer.textContent).toContain("No staged deployment phases");
    expect(zeroContainer.textContent).toContain("No proposed option positions");
    expect(zeroContainer.textContent).toContain("No active owner Market Notes");
  });

  it("handles load errors with retry, save errors preserving drawer, and read-only viewer lock", async () => {
    const latestMock = vi
      .fn()
      .mockRejectedValueOnce(new Error("Network down"))
      .mockRejectedValueOnce("non-error-failure")
      .mockResolvedValueOnce(sampleResponse(samplePlan(), false));
    const setPrefMock = vi
      .fn()
      .mockRejectedValueOnce(new Error("Save rejected"))
      .mockRejectedValueOnce("non-error-save");

    const gateway: DailyRedeploymentGateway = {
      holdingsOverlap: vi.fn().mockRejectedValue(new Error("not loaded")),
      latest: latestMock,
      setPreference: setPrefMock,
    };

    const container = await render(
      <DailyRedeploymentWorkspace gateway={gateway} />
    );
    await flush();
    expect(container.textContent).toContain("Network down");

    const retryBtn = [...container.querySelectorAll("button")].find((btn) =>
      btn.textContent?.includes("Retry")
    );
    await act(async () => {
      retryBtn?.click();
    });
    await flush();
    expect(container.textContent).toContain(
      "Failed to load daily redeployment plan"
    );

    const retryBtn2 = [...container.querySelectorAll("button")].find((btn) =>
      btn.textContent?.includes("Retry")
    );
    await act(async () => {
      retryBtn2?.click();
    });
    await flush();

    // Open drawer and trigger both Error and non-Error save rejections
    const inspectBtn = [...container.querySelectorAll("button")].find((btn) =>
      btn.textContent?.includes("Inspect payoff")
    );
    await act(async () => {
      inspectBtn?.click();
    });
    const saveBtn = [...container.querySelectorAll("button")].find((btn) =>
      btn.textContent?.includes("Save preference")
    );
    await act(async () => {
      saveBtn?.click();
    });
    await flush();
    expect(container.textContent).toContain("Save rejected");

    await act(async () => {
      saveBtn?.click();
    });
    await flush();
    expect(container.textContent).toContain("Failed to save preference");

    // Read-only viewer renders locked notice
    const viewerGw: DailyRedeploymentGateway = {
      holdingsOverlap: vi.fn().mockRejectedValue(new Error("not loaded")),
      latest: vi.fn().mockResolvedValue(sampleResponse(samplePlan(), true)),
      setPreference: vi.fn(),
    };
    const viewerContainer = await render(
      <DailyRedeploymentWorkspace gateway={viewerGw} />
    );
    await flush();
    const viewerInspect = [...viewerContainer.querySelectorAll("button")].find(
      (btn) => btn.textContent?.includes("Inspect payoff")
    );
    await act(async () => {
      viewerInspect?.click();
    });
    expect(viewerContainer.textContent).toContain(
      "Read-only viewer session: preferences are locked."
    );
  });

  it("preserves keyboard focus inside an open drawer across preference saves and restores focus on close", async () => {
    const plan = samplePlan();
    const updatedPos = samplePosition({
      operatorNote: "Confirmed after open",
      operatorPreference: "approved_proposal",
    });
    const setPrefMock = vi.fn().mockResolvedValue({
      liveExecutionEnabled: false,
      position: updatedPos,
      proposalOnly: true,
    });
    const gateway: DailyRedeploymentGateway = {
      holdingsOverlap: vi.fn().mockRejectedValue(new Error("not loaded")),
      latest: vi.fn().mockResolvedValue(sampleResponse(plan, false)),
      setPreference: setPrefMock,
    };

    const container = await render(
      <DailyRedeploymentWorkspace gateway={gateway} />
    );
    await flush();

    const inspectBtn = [...container.querySelectorAll("button")].find((btn) =>
      btn.textContent?.includes("Inspect payoff")
    );
    expect(inspectBtn).toBeDefined();
    inspectBtn?.focus();
    await act(async () => {
      inspectBtn?.click();
    });

    const closeBtn = container.querySelector<HTMLButtonElement>(
      'button[aria-label="Close position detail"]'
    );
    const saveBtn = [...container.querySelectorAll("button")].find((btn) =>
      btn.textContent?.includes("Save preference")
    );
    expect(document.activeElement).toBe(closeBtn);
    expect(saveBtn).toBeDefined();

    saveBtn?.focus();
    expect(document.activeElement).toBe(saveBtn);
    await act(async () => {
      saveBtn?.click();
    });
    await flush();

    expect(setPrefMock).toHaveBeenCalledTimes(1);
    expect(document.activeElement).toBe(saveBtn);
    expect(document.activeElement).not.toBe(closeBtn);

    await act(async () => {
      closeBtn?.click();
    });
    expect(document.activeElement).toBe(inspectBtn);
  });
});
