import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import {
  AUTHORIZATION_ERROR_CODES,
  AuthAuthorizationError,
  type SafeAuthSession,
} from "@darkfactory/auth/server";
import type {
  DailyRedeploymentPlanRow,
  DailyRedeploymentPositionRow,
} from "@darkfactory/db/schema";
import type {
  DailyRedeploymentRepository,
  Repositories,
} from "@darkfactory/db/server";
import { ORPCError } from "@orpc/client";
import { afterEach, describe, expect, it, vi } from "vitest";

import { createApiClient } from "./client.ts";
import {
  type DailyRedeploymentIngestInput,
  DailyRedeploymentIngestInputSchema,
} from "./contracts/daily-redeployment.ts";
import { GOLIVE_EXIT_RULE } from "./contracts/golive-drafts.ts";
import { resetBasketHistoryCache } from "./server/basket-history.ts";
import { createApiContext } from "./server/context.ts";
import { handleApiRequest, researchChatResponse } from "./server/handler.ts";
import { setIbkrMonitorFetchOptionsForTesting } from "./server/ibkr-monitor.ts";
import { setPortfolioRiskOptionsForTesting } from "./server/portfolio-risk.ts";

const NOW = new Date("2026-12-18T05:00:00.000Z");

const makeSession = (
  email: string,
  userId = "user-operator"
): SafeAuthSession => ({
  principal: {
    role: "member",
    status: "active",
    userId,
  },
  session: {
    createdAt: NOW,
    expiresAt: new Date("2026-12-25T05:00:00.000Z"),
    id: "session-1",
    ipAddress: null,
    updatedAt: NOW,
    userAgent: null,
    userId,
  },
  user: {
    createdAt: NOW,
    email,
    emailVerified: true,
    id: userId,
    image: null,
    name: userId,
    role: "member",
    status: "active",
    updatedAt: NOW,
  },
});

const validIngestPayload = (
  overrides: Partial<DailyRedeploymentIngestInput> = {}
): DailyRedeploymentIngestInput => ({
  buckets: [
    {
      currentPct: 1,
      id: "trend",
      name: "Trend & index beta",
      status: "underweight",
      targetPct: 2,
    },
  ],
  currentAtRiskPct: 1,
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
      id: "note-1",
      reviewBy: "2026-12-31",
      stance: "risk-off",
      theme: "Fed rate hike pressure",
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
  positions: [
    {
      action: "open",
      bucketId: "trend",
      contracts: 3,
      currentNlvPct: 0,
      dte: 45,
      executionMode: "manual_approval",
      exitRule: GOLIVE_EXIT_RULE,
      gateInputs: {
        earningsWithin7Days: false,
        existingOpenPremiumUsd: 0,
        qualityHoldPassed: true,
      },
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
      phaseId: "phase-open",
      positionKey: "spy-trend-call-debit",
      rank: 1,
      rationale: "Core index trend defined-risk call debit spread",
      spotPrice: 710,
      structure: "callDebitVertical",
      symbol: "SPY",
      targetNlvPct: 0.5,
    },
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
  ...overrides,
});

const createInMemoryRepo = (): DailyRedeploymentRepository => {
  const plans = new Map<string, DailyRedeploymentPlanRow>();
  const positions = new Map<string, DailyRedeploymentPositionRow[]>();

  return {
    getByDateOrLatest: async (planDate) => {
      const sortedDates = [...plans.keys()].sort().reverse();
      const recentPlans = sortedDates.map((d) => {
        const plan = plans.get(d)!;
        const pos = positions.get(d) ?? [];
        return {
          approvedCount: pos.filter(
            (p) => p.operatorPreference === "approved_proposal"
          ).length,
          autoEligibleCount: pos.filter(
            (p) => p.operatorPreference === "auto_rebalance_eligible"
          ).length,
          generatedAt: plan.generatedAt,
          passedGateCount: pos.filter((p) => p.gatesJson.every((g) => g.passed))
            .length,
          planDate: plan.planDate,
          positionCount: pos.length,
          regimeSummary: plan.regimeSummary,
          targetAtRiskPct: plan.targetAtRiskPct,
        };
      });
      const targetDate = planDate ?? sortedDates[0];
      const targetPlan =
        targetDate === undefined ? undefined : plans.get(targetDate);
      if (targetPlan === undefined) {
        return { recentPlans, snapshot: null };
      }
      return {
        recentPlans,
        snapshot: {
          plan: targetPlan,
          positions: positions.get(targetPlan.planDate) ?? [],
        },
      };
    },
    getPosition: async (planDate, positionKey) => {
      return (
        (positions.get(planDate) ?? []).find(
          (pos) => pos.positionKey === positionKey
        ) ?? null
      );
    },
    listThreeXLeveragedSymbols: async () => ["TQQQ", "SQQQ"],
    setPreference: async (input) => {
      const list = positions.get(input.planDate) ?? [];
      const idx = list.findIndex((p) => p.positionKey === input.positionKey);
      if (idx === -1) return null;
      const updated: DailyRedeploymentPositionRow = {
        ...list[idx]!,
        operatorNote: input.note,
        operatorPreference: input.preference,
        preferenceUpdatedAt: NOW,
        preferenceUpdatedBy: input.updatedBy,
      };
      list[idx] = updated;
      return updated;
    },
    upsertPlan: async (plan, rows) => {
      plans.set(plan.planDate, { ...plan, updatedAt: NOW });
      positions.set(
        plan.planDate,
        rows.map((r) => ({
          ...r,
          operatorNote: null,
          operatorPreference: "manual_pending",
          planDate: plan.planDate,
          preferenceUpdatedAt: null,
          preferenceUpdatedBy: null,
        }))
      );
      return {
        planDate: plan.planDate,
        positionCount: rows.length,
        storedAt: NOW,
      };
    },
  };
};

type ClientOptions = Readonly<{
  session?: SafeAuthSession | null;
  apiKeyAccess?: "read" | "write";
  repo?: DailyRedeploymentRepository | undefined;
  releaseDatabaseScope?: () => Promise<void>;
  // The ibkr-monitor base URL and the history service, for dailyRedeployment.holdingsOverlap.
  ibkrMonitor?: string;
  marketHistory?: Readonly<{ token: string; url: string }>;
}>;

const makeClient = (options: ClientOptions) =>
  createApiClient({
    baseUrl: "https://darkfactory.localhost",
    fetch: async (request: Request) => {
      const headers = new Headers(request.headers);
      if (options.apiKeyAccess !== undefined) {
        headers.set("x-api-key", "test-key");
      }
      const reqWithHeaders = new Request(request, { headers });
      const denied = () =>
        new AuthAuthorizationError(
          AUTHORIZATION_ERROR_CODES.AUTH_REQUIRED,
          401
        );
      const baseContextOptions = {
        agentViewerEmails: ["viewer@domain.test"],
        capabilities: {
          ai: false,
          analytics: false,
          emailDelivery: false,
          telemetryExport: false,
        },
        ibkrMonitor: options.ibkrMonitor ?? null,
        marketHistory: options.marketHistory ?? null,
        operatorEmails: ["operator@domain.test"],
        ...(options.releaseDatabaseScope === undefined
          ? {}
          : { releaseDatabaseScope: options.releaseDatabaseScope }),
        repositories: {
          dailyRedeployment: options.repo,
        } as unknown as Repositories,
        requestId: "req-daily-redeployment",
        requireRole: async () => {
          throw denied();
        },
        requireSession: async () => {
          if (options.session === null || options.session === undefined) {
            throw denied();
          }
          return options.session;
        },
      };
      const context =
        options.apiKeyAccess === undefined
          ? createApiContext(reqWithHeaders, baseContextOptions)
          : createApiContext(reqWithHeaders, {
              ...baseContextOptions,
              agentApiKeys: {
                authenticate: async () => ({
                  access: options.apiKeyAccess as "read" | "write",
                  apiKeyId: "key-1",
                  email: "operator@domain.test",
                  emailVerified: true,
                  name: "Operator",
                  role: "member" as const,
                  status: "active" as const,
                  userId: "user-operator",
                }),
                create: vi.fn(),
                list: vi.fn(),
                revoke: vi.fn(),
              },
            });
      return handleApiRequest(reqWithHeaders, context);
    },
  });

const failure = (promise: Promise<unknown>) =>
  promise.then(
    () => new Error("Expected failure"),
    (error: unknown) => error
  );

describe("dailyRedeployment contract validation", () => {
  it("rejects malformed legs, duplicate keys, and duplicate ranks", () => {
    const base = validIngestPayload();
    expect(DailyRedeploymentIngestInputSchema.safeParse(base).success).toBe(
      true
    );

    const badLegs = validIngestPayload({
      positions: [
        {
          ...base.positions[0]!,
          legs: [base.positions[0]!.legs[0]!],
        },
      ],
    });
    expect(DailyRedeploymentIngestInputSchema.safeParse(badLegs).success).toBe(
      false
    );

    const dupKeyAndRank = validIngestPayload({
      positions: [base.positions[0]!, base.positions[0]!],
    });
    const parsedDup =
      DailyRedeploymentIngestInputSchema.safeParse(dupKeyAndRank);
    expect(parsedDup.success).toBe(false);
  });

  it("keeps payloads valid that predate the bid/ask check, blocked list, and bottom verdict", () => {
    const old = validIngestPayload();
    expect(old).not.toHaveProperty("blockedProposals");
    expect(old).not.toHaveProperty("bottomVerdict");
    expect(old.positions[0]).not.toHaveProperty("bidAskCheck");
    expect(DailyRedeploymentIngestInputSchema.parse(old)).toEqual(old);
  });

  it("requires a known status and a reason for the new verdicts", () => {
    const position = validIngestPayload().positions[0]!;
    const accepts = (overrides: Record<string, unknown>) =>
      DailyRedeploymentIngestInputSchema.safeParse({
        ...validIngestPayload(),
        ...overrides,
      }).success;
    const withCheck = (bidAskCheck: unknown) => ({
      positions: [{ ...position, bidAskCheck }],
    });

    for (const status of ["pass", "blocked", "not_live"]) {
      expect(accepts(withCheck({ detail: "reason", status }))).toBe(true);
      expect(accepts(withCheck({ detail: " ", status }))).toBe(false);
    }
    expect(accepts(withCheck({ detail: "reason", status: "unknown" }))).toBe(
      false
    );
    for (const verdict of ["wait", "confirmed_bottom"]) {
      expect(accepts({ bottomVerdict: { reason: "reason", verdict } })).toBe(
        true
      );
      expect(accepts({ bottomVerdict: { reason: "", verdict } })).toBe(false);
    }
    expect(
      accepts({ bottomVerdict: { reason: "reason", verdict: "buy" } })
    ).toBe(false);
  });

  it("rejects a blocked list with duplicates or that contradicts its position", () => {
    const position = validIngestPayload().positions[0]!;
    const blocked = {
      positionKey: position.positionKey,
      reason: "Spread too wide",
      structure: position.structure,
      symbol: position.symbol,
    };
    const issues = (overrides: Partial<DailyRedeploymentIngestInput>) =>
      DailyRedeploymentIngestInputSchema.safeParse(
        validIngestPayload(overrides)
      ).error?.issues.map((issue) => issue.message) ?? [];

    expect(
      issues({ blockedProposals: [blocked, blocked], positions: [] })
    ).toEqual(["Duplicate blocked positionKey: spy-trend-call-debit"]);

    const contradiction =
      "spy-trend-call-debit is on the blocked list but its position is not blocked by the bid/ask check";
    expect(issues({ blockedProposals: [blocked] })).toEqual([contradiction]);
    expect(
      issues({
        blockedProposals: [blocked],
        positions: [
          { ...position, bidAskCheck: { detail: "ok", status: "pass" } },
        ],
      })
    ).toEqual([contradiction]);
    expect(
      issues({
        blockedProposals: [blocked],
        positions: [
          { ...position, bidAskCheck: { detail: "wide", status: "blocked" } },
        ],
      })
    ).toEqual([]);
    for (const mismatch of [
      { symbol: "QQQ" },
      { structure: "putDebitVertical" as const },
    ]) {
      expect(
        issues({
          blockedProposals: [{ ...blocked, ...mismatch }],
          positions: [
            { ...position, bidAskCheck: { detail: "wide", status: "blocked" } },
          ],
        })
      ).toEqual([
        "spy-trend-call-debit has another symbol or structure on the blocked list than in its position",
      ]);
    }
  });
});

describe("dailyRedeployment procedures, auth boundaries, and redaction", () => {
  it("returns STORAGE_ERROR when repository is not configured", async () => {
    const client = makeClient({
      repo: undefined,
      session: makeSession("operator@domain.test"),
    });
    const err = await failure(client.dailyRedeployment.latest({}));
    expect(err).toBeInstanceOf(ORPCError);
    expect(err).toMatchObject({ code: "STORAGE_ERROR" });
  });

  it("ingests with write API key, redacts account fields on API-key reads, and serves full plan to operator session", async () => {
    const repo = createInMemoryRepo();
    const operatorClient = makeClient({
      repo,
      session: makeSession("operator@domain.test"),
    });
    const viewerClient = makeClient({
      repo,
      session: makeSession("viewer@domain.test", "user-viewer"),
    });
    const writeKeyClient = makeClient({ apiKeyAccess: "write", repo });
    const readKeyClient = makeClient({ apiKeyAccess: "read", repo });

    // Empty read
    const empty = await operatorClient.dailyRedeployment.latest({});
    expect(empty.plan).toBeNull();
    expect(empty.proposalOnly).toBe(true);
    expect(empty.liveExecutionEnabled).toBe(false);
    expect(empty.viewerReadOnly).toBe(false);

    // Read-only key cannot ingest
    expect(
      await failure(
        writeKeyClient.dailyRedeployment.setPreference({
          planDate: "2026-12-18",
          positionKey: "spy-trend-call-debit",
          preference: "approved_proposal",
        })
      )
    ).toMatchObject({ code: "FORBIDDEN" });
    expect(
      await failure(
        readKeyClient.dailyRedeployment.ingest(validIngestPayload())
      )
    ).toMatchObject({ code: "FORBIDDEN" });
    expect(
      await failure(viewerClient.dailyRedeployment.ingest(validIngestPayload()))
    ).toMatchObject({ code: "FORBIDDEN" });

    // Ingest with write key succeeds and recomputes server-side gates
    const payload = validIngestPayload({
      positions: [
        validIngestPayload().positions[0]!,
        {
          ...validIngestPayload().positions[0]!,
          bucketId: "missing-bucket-fallback",
          executionMode: "auto_eligible_intraday",
          phaseId: "missing-phase-fallback",
          positionKey: "spy-0dte-auto",
          rank: 2,
        },
        {
          ...validIngestPayload().positions[0]!,
          contracts: 20, // breaches 2% max loss -> Blocked
          positionKey: "qqq-blocked-oversize",
          rank: 3,
          symbol: "QQQ",
        },
      ],
    });
    const ingested = await writeKeyClient.dailyRedeployment.ingest(payload);
    expect(ingested).toMatchObject({
      allPassedCount: 2,
      blockedCount: 1,
      planDate: "2026-12-18",
      positionCount: 3,
    });

    // API key read redacts account/USD/contract/reportUrls/operatorNote/gateInputs/gate-USD/scaled-Greeks
    const keyRead = await readKeyClient.dailyRedeployment.latest({});
    expect(keyRead.viewerReadOnly).toBe(true);
    expect(keyRead.plan?.nlvReferenceUsd).toBeNull();
    expect(keyRead.plan?.reportUrls).toEqual({
      htmlUrl: null,
      pdfFilename: null,
    });
    expect(keyRead.plan?.positions[0]?.contracts).toBeNull();
    expect(keyRead.plan?.positions[0]?.maxLossUsd).toBeNull();
    expect(keyRead.plan?.positions[0]?.maxProfitUsd).toBeNull();
    expect(keyRead.plan?.positions[0]?.netDebitOrCreditUsd).toBeNull();
    expect(keyRead.plan?.positions[0]?.operatorNote).toBeNull();
    expect(keyRead.plan?.positions[0]?.preferenceUpdatedBy).toBeNull();
    expect(
      keyRead.plan?.positions[0]?.gateInputs.existingOpenPremiumUsd
    ).toBeNull();
    expect(
      keyRead.plan?.positions[0]?.gates.find(
        (g) => g.id === "max_loss_2pct_nlv"
      )?.detail
    ).toBe("0.50% NLV vs 2.0% cap");
    // Per-contract delta (0.52 - 0.30 = 0.22), never scaled by 3 contracts (0.66)
    expect(keyRead.plan?.positions[0]?.greeks.delta).toBeCloseTo(0.22, 4);
    expect(keyRead.plan?.positions[1]?.bucketName).toBe(
      "missing-bucket-fallback"
    );
    expect(keyRead.plan?.positions[1]?.phaseWindowLabel).toBe(
      "missing-phase-fallback"
    );

    // Agent viewer read gets read-only flag and cannot mutate preferences
    const viewerRead = await viewerClient.dailyRedeployment.latest({
      planDate: "2026-12-18",
    });
    expect(viewerRead.viewerReadOnly).toBe(true);
    expect(viewerRead.plan?.nlvReferenceUsd).toBe(360_000);
    expect(
      await failure(
        viewerClient.dailyRedeployment.setPreference({
          planDate: "2026-12-18",
          positionKey: "spy-trend-call-debit",
          preference: "approved_proposal",
        })
      )
    ).toMatchObject({ code: "FORBIDDEN" });

    // Operator session saves preference + note, and enforces blocked / intraday guardrails
    const approved = await operatorClient.dailyRedeployment.setPreference({
      note: "Approved for tomorrow open",
      planDate: "2026-12-18",
      positionKey: "spy-trend-call-debit",
      preference: "approved_proposal",
    });
    expect(approved.proposalOnly).toBe(true);
    expect(approved.liveExecutionEnabled).toBe(false);
    expect(approved.position.operatorPreference).toBe("approved_proposal");
    expect(approved.position.operatorNote).toBe("Approved for tomorrow open");
    expect(approved.position.preferenceUpdatedBy).toBe("user-operator");
    expect(approved.position.preferenceUpdatedAt).not.toBeNull();

    // Auto-rebalance allowed for auto_eligible_intraday position; empty note clears to null
    const auto = await operatorClient.dailyRedeployment.setPreference({
      note: "",
      planDate: "2026-12-18",
      positionKey: "spy-0dte-auto",
      preference: "auto_rebalance_eligible",
    });
    expect(auto.position.operatorPreference).toBe("auto_rebalance_eligible");
    expect(auto.position.operatorNote).toBeNull();

    // Rejects auto_rebalance_eligible on manual_approval position
    expect(
      await failure(
        operatorClient.dailyRedeployment.setPreference({
          planDate: "2026-12-18",
          positionKey: "spy-trend-call-debit",
          preference: "auto_rebalance_eligible",
        })
      )
    ).toMatchObject({ code: "BAD_REQUEST" });

    // Rejects approving a gate-blocked position
    expect(
      await failure(
        operatorClient.dailyRedeployment.setPreference({
          planDate: "2026-12-18",
          positionKey: "qqq-blocked-oversize",
          preference: "approved_proposal",
        })
      )
    ).toMatchObject({ code: "BAD_REQUEST" });

    // Missing position returns NOT_FOUND
    expect(
      await failure(
        operatorClient.dailyRedeployment.setPreference({
          planDate: "2026-12-18",
          positionKey: "does-not-exist",
          preference: "skipped",
        })
      )
    ).toMatchObject({ code: "NOT_FOUND" });

    // Fallback labels when plan snapshot is absent after setPreference
    const noPlanOnReadRepo: DailyRedeploymentRepository = {
      ...repo,
      getByDateOrLatest: async () => ({ recentPlans: [], snapshot: null }),
    };
    const noPlanClient = makeClient({
      repo: noPlanOnReadRepo,
      session: makeSession("operator@domain.test"),
    });
    const fallbackLabeled = await noPlanClient.dailyRedeployment.setPreference({
      planDate: "2026-12-18",
      positionKey: "spy-trend-call-debit",
      preference: "skipped",
    });
    expect(fallbackLabeled.position.bucketName).toBe("trend");
    expect(fallbackLabeled.position.phaseWindowLabel).toBe("phase-open");

    // Race where update returns null also returns NOT_FOUND
    const disappearingRepo: DailyRedeploymentRepository = {
      ...repo,
      setPreference: async () => null,
    };
    const raceClient = makeClient({
      repo: disappearingRepo,
      session: makeSession("operator@domain.test"),
    });
    expect(
      await failure(
        raceClient.dailyRedeployment.setPreference({
          planDate: "2026-12-18",
          positionKey: "spy-trend-call-debit",
          preference: "skipped",
        })
      )
    ).toMatchObject({ code: "NOT_FOUND" });
  });

  it.each([
    { form: "absent", plan: {}, position: {} },
    {
      form: "null",
      plan: { blockedProposals: null, bottomVerdict: null },
      position: { bidAskCheck: null },
    },
  ])(
    "serves plans with $form new fields as five gates, no verdict, and an empty blocked list",
    async ({ plan: planFields, position }) => {
      const client = makeClient({
        repo: createInMemoryRepo(),
        session: makeSession("operator@domain.test"),
      });
      expect(
        await client.dailyRedeployment.ingest(
          validIngestPayload({
            ...planFields,
            positions: [{ ...validIngestPayload().positions[0]!, ...position }],
          })
        )
      ).toMatchObject({
        allPassedCount: 1,
        blockedCount: 0,
        quotesNotLiveCount: 0,
      });
      const { plan } = await client.dailyRedeployment.latest({});
      expect(plan?.blockedProposals).toEqual([]);
      expect(plan?.bottomVerdict).toBeNull();
      expect(plan?.positions[0]?.gates).toHaveLength(5);
      expect(plan?.positions[0]?.allGatesPassed).toBe(true);
    }
  );

  it("stores and serves the sixth gate, blocked list, and bottom verdict", async () => {
    const repo = createInMemoryRepo();
    const client = makeClient({
      repo,
      session: makeSession("operator@domain.test"),
    });
    const base = validIngestPayload().positions[0]!;
    const blockedProposals = [
      {
        positionKey: "eem-put-credit",
        reason: "Short leg has no bid",
        structure: "putCreditVertical" as const,
        symbol: "EEM",
      },
    ];
    const bottomVerdict = {
      reason: "2 of 4 bottom signals confirmed",
      verdict: "wait" as const,
    };
    const ingested = await client.dailyRedeployment.ingest(
      validIngestPayload({
        blockedProposals,
        bottomVerdict,
        positions: (["pass", "blocked", "not_live"] as const).map(
          (status, index) => ({
            ...base,
            bidAskCheck: { detail: `${status} detail`, status },
            positionKey: `spy-${status}`,
            rank: index + 1,
          })
        ),
      })
    );
    expect(ingested).toMatchObject({
      allPassedCount: 1,
      blockedCount: 1,
      positionCount: 3,
      quotesNotLiveCount: 1,
    });

    for (const reader of [client, makeClient({ apiKeyAccess: "read", repo })]) {
      const { plan } = await reader.dailyRedeployment.latest({});
      // The blocked position that the generator left off the list is added.
      expect(plan?.blockedProposals).toEqual([
        ...blockedProposals,
        {
          positionKey: "spy-blocked",
          reason: "blocked detail",
          structure: "callDebitVertical",
          symbol: "SPY",
        },
      ]);
      expect(plan?.bottomVerdict).toEqual(bottomVerdict);
      expect(plan?.positions.map((pos) => pos.gates[5])).toEqual(
        (["pass", "blocked", "not_live"] as const).map((status) => ({
          detail: `${status} detail`,
          id: "bid_ask_spread",
          label: "Bid/ask spread",
          passed: status === "pass",
          status,
        }))
      );
      expect(plan?.positions.map((pos) => pos.allGatesPassed)).toEqual([
        true,
        false,
        false,
      ]);
    }

    // A blocked position that is already on the list is not added twice.
    const listed = {
      positionKey: "spy-blocked",
      reason: "Reported reason",
      structure: base.structure,
      symbol: base.symbol,
    };
    await client.dailyRedeployment.ingest(
      validIngestPayload({
        blockedProposals: [listed],
        planDate: "2026-12-17",
        positions: [
          {
            ...base,
            bidAskCheck: { detail: "Gate reason", status: "blocked" },
            positionKey: "spy-blocked",
          },
        ],
      })
    );
    expect(
      (await client.dailyRedeployment.latest({ planDate: "2026-12-17" })).plan
        ?.blockedProposals
    ).toEqual([listed]);

    // A spread that is wide or was never checked against live quotes is not approvable.
    for (const positionKey of ["spy-blocked", "spy-not_live"]) {
      expect(
        await failure(
          client.dailyRedeployment.setPreference({
            planDate: "2026-12-18",
            positionKey,
            preference: "approved_proposal",
          })
        )
      ).toMatchObject({ code: "BAD_REQUEST" });
    }
  });

  it("sets Cache-Control private, no-store on dailyRedeployment responses", () => {
    const res = researchChatResponse(
      new Request(
        "https://darkfactory.localhost/api/orpc/dailyRedeployment/latest"
      ),
      new Response("{}", { status: 200 })
    );
    expect(res.headers.get("Cache-Control")).toBe(
      "private, no-store, max-age=0"
    );
    expect(res.headers.get("CDN-Cache-Control")).toBe("no-store");
  });

  it("static import isolation: daily-redeployment modules never import order, execution, or arming paths", () => {
    const files = [
      resolve(import.meta.dirname, "daily-redeployment-math.ts"),
      resolve(import.meta.dirname, "contracts/daily-redeployment.ts"),
      resolve(import.meta.dirname, "contracts/redeployment-overlap.ts"),
      resolve(import.meta.dirname, "portfolio-risk/holdings-overlap.ts"),
      resolve(import.meta.dirname, "portfolio-risk/history-returns.ts"),
      resolve(import.meta.dirname, "server/daily-redeployment.ts"),
    ];
    const forbidden = [
      "vertex-orders",
      "nautilus-arm",
      "order-gateway",
      "order-bridge",
      "golive-send-gate",
    ];
    for (const file of files) {
      const source = readFileSync(file, "utf8");
      for (const token of forbidden) {
        expect(source).not.toContain(token);
      }
    }
  });
});

// A stored plan with three ideas: two pass every gate, one breaks the 2% max-loss gate.
const storedPlanPayload = (): DailyRedeploymentIngestInput => {
  const [base] = validIngestPayload().positions;
  if (base === undefined) throw new Error("Expected one position");
  return validIngestPayload({
    positions: [
      base,
      {
        ...base,
        contracts: 40,
        positionKey: "idea-oversized",
        rank: 2,
        symbol: "IDEA",
        targetNlvPct: 6.67,
      },
      { ...base, positionKey: "gone-call-debit", rank: 3, symbol: "GONE" },
    ],
  });
};

const responseHash = (response: unknown): string =>
  createHash("sha256").update(JSON.stringify(response)).digest("hex");

describe("dailyRedeployment.holdingsOverlap", () => {
  const MONITOR = "http://127.0.0.1:3461";
  const HISTORY = {
    token: "h".repeat(43),
    url: "https://quantvps.tailnet.test:8443/vertex-history/v1",
  };
  const operator = makeSession("operator@domain.test");
  const json = (value: unknown, status = 200) =>
    new Response(JSON.stringify(value), {
      headers: { "content-type": "application/json" },
      status,
    });

  const heldRow = (id: string, symbol: string, secType = "STK") => ({
    avgPrice: 50,
    costBasis: 5000,
    currency: "USD",
    dailyPnl: 0,
    desc: symbol,
    expiry: "",
    id,
    last: 55,
    marketValue: 5500,
    multiplier: 1,
    position: 100,
    realized: 0,
    right: "",
    secType,
    strike: 0,
    symbol,
    unrealized: 0,
    unrealizedPct: 0,
    weightPct: 5.5,
  });
  const monitorSnapshot = (
    positions: readonly ReturnType<typeof heldRow>[],
    bridge = "live"
  ) => ({
    account: {
      configuredMode: "paper",
      mode: "paper",
      modeConfirmedAt: NOW.getTime(),
      modeError: null,
      modeSource: "confirmed",
      reportedMode: "paper",
    },
    accountCount: 1,
    completed: [],
    errors: [],
    executions: [],
    options: { names: [], rows: [], today: "2026-12-18", totals: {} },
    orders: [],
    ordersAsOf: NOW.getTime(),
    pnl: { daily: 0, realized: 0, unrealized: 0 },
    positions,
    status: {
      ageS: 2,
      bridge,
      dataAsOf: NOW.getTime(),
      lastError: "",
      serverTime: NOW.getTime(),
      since: NOW.getTime(),
      stale: false,
    },
    summary: { NetLiquidation: 100_000 },
  });

  const market = (day: number) => 0.01 * Math.sin(day);
  const DAILY: Record<string, (day: number) => number> = {
    HELD: (day) => market(day) + 0.0005 * Math.cos(5 * day),
    IDEA: (day) => 1.5 * market(day),
    SPY: market,
  };
  const historyFetch = async (url: string | URL | Request) => {
    const symbol = new URL(String(url)).searchParams.get("symbol") ?? "";
    const daily = DAILY[symbol];
    if (daily === undefined)
      return json({ error: "paced", message: "pacing" }, 429);
    let close = 100;
    const bars = Array.from({ length: 100 }, (_, day) => {
      close *= 1 + daily(day);
      return {
        c: close,
        h: close,
        l: close,
        o: close,
        t: Date.UTC(2026, 0, 1 + day) / 1000,
        v: 1,
      };
    });
    return json({
      as_of: "2026-12-18T00:00:00Z",
      bars,
      cache: { age_seconds: 0, hit: false, stale: false, ttl_seconds: 3600 },
      client_id: 77,
      contract: {
        conId: 1,
        currency: "USD",
        exchange: "SMART",
        lastTradeDateOrContractMonth: null,
        localSymbol: symbol,
        longName: null,
        matches: 1,
        multiplier: null,
        secType: "STK",
        timeZoneId: null,
      },
      count: bars.length,
      fetched_at: "2026-12-18T00:00:00Z",
      request: {
        barSize: "1 day",
        contractMonth: null,
        currency: "USD",
        duration: "1 Y",
        exchange: "SMART",
        secType: "STK",
        symbol,
        useRTH: true,
        whatToShow: "TRADES",
      },
      schema: "vertex-history-bars-v2",
      source: "ibkr-gateway",
      volume_unit: "shares",
    });
  };
  const monitorAnswers = (answer: () => Promise<Response>) => {
    setIbkrMonitorFetchOptionsForTesting({ fetch: answer, now: () => NOW });
  };
  const storedRepo = async () => {
    const repo = createInMemoryRepo();
    await makeClient({ repo, session: operator }).dailyRedeployment.ingest(
      storedPlanPayload()
    );
    return repo;
  };

  afterEach(() => {
    setIbkrMonitorFetchOptionsForTesting({});
    setPortfolioRiskOptionsForTesting({});
    resetBasketHistoryCache();
  });

  it("gives every idea of a stored plan a correlation, name and beta, or the reason why not", async () => {
    monitorAnswers(async () =>
      json(
        monitorSnapshot([
          heldRow("1", "HELD"),
          heldRow("2", "NOBARS"),
          heldRow("3", "ES", "FUT"),
        ])
      )
    );
    setPortfolioRiskOptionsForTesting({ fetch: historyFetch });
    const releaseDatabaseScope = vi.fn(async () => undefined);
    const overlap = await makeClient({
      ibkrMonitor: MONITOR,
      marketHistory: HISTORY,
      releaseDatabaseScope,
      repo: await storedRepo(),
      session: operator,
    }).dailyRedeployment.holdingsOverlap({ planDate: "2026-12-18" });

    expect(overlap.planDate).toBe("2026-12-18");
    expect(overlap.holdings).toMatchObject({
      connected: true,
      missingHistory: [{ symbol: "NOBARS" }],
      names: 2,
      notCompared: 1,
      reason: null,
    });
    const [spy, idea, gone] = overlap.ideas;
    expect(overlap.ideas).toHaveLength(3);
    expect(spy).toMatchObject({
      beta: { observations: 99, status: "estimate" },
      correlation: { comparedNames: 1, heldSymbol: "HELD", observations: 99 },
      symbol: "SPY",
    });
    expect(idea).toMatchObject({
      alreadyHeld: false,
      beta: { beta: expect.closeTo(1.5, 6), status: "estimate" },
      correlation: { heldSymbol: "HELD", status: "estimate" },
      symbol: "IDEA",
    });
    expect(gone).toMatchObject({
      beta: { reason: expect.stringMatching(/^GONE: ./u) },
      correlation: { reason: expect.stringMatching(/^GONE: ./u) },
      symbol: "GONE",
    });
    // The slow history reads must not hold the request's database slot.
    expect(releaseDatabaseScope).toHaveBeenCalled();
  });

  it("leaves the ranking, sizes and gates of the stored plan byte-identical", async () => {
    const repo = await storedRepo();
    monitorAnswers(async () =>
      json(monitorSnapshot([heldRow("1", "HELD"), heldRow("2", "IDEA")]))
    );
    setPortfolioRiskOptionsForTesting({ fetch: historyFetch });
    const writes = [
      vi.spyOn(repo, "upsertPlan"),
      vi.spyOn(repo, "setPreference"),
    ];
    const client = makeClient({
      ibkrMonitor: MONITOR,
      marketHistory: HISTORY,
      repo,
      session: operator,
    });
    const before = await client.dailyRedeployment.latest({});
    const overlap = await client.dailyRedeployment.holdingsOverlap({});
    expect(overlap.ideas[1]).toMatchObject({
      alreadyHeld: true,
      correlation: { correlation: 1, heldSymbol: "IDEA" },
    });
    const after = await client.dailyRedeployment.latest({});

    expect(JSON.stringify(after)).toBe(JSON.stringify(before));
    for (const write of writes) expect(write).not.toHaveBeenCalled();
    expect(
      after.plan?.positions.map((pos) => [
        pos.rank,
        pos.positionKey,
        pos.contracts,
        pos.targetNlvPct,
        pos.maxLossNlvPct,
        pos.gates.filter((gate) => !gate.passed).map((gate) => gate.id),
      ])
    ).toEqual([
      [1, "spy-trend-call-debit", 3, 0.5, 0.5, []],
      [
        2,
        "idea-oversized",
        40,
        6.67,
        6.6667,
        ["max_loss_2pct_nlv", "premium_cap_per_name"],
      ],
      [3, "gone-call-debit", 3, 0.5, 0.5, []],
    ]);
    // SHA-256 of this whole answer, computed with the code of b68d8452 (before the overlap column).
    expect(responseHash(after)).toBe(
      "46157e5074f2dfd307a7da6e238ce6d20ec1373f6567f0a12615e86dbc9b5804"
    );
  });

  it("reads unknown holdings as unknown and still gives the beta", async () => {
    const repo = await storedRepo();
    setPortfolioRiskOptionsForTesting({ fetch: historyFetch });
    const read = async (ibkrMonitor?: string) =>
      await makeClient({
        ...(ibkrMonitor === undefined ? {} : { ibkrMonitor }),
        marketHistory: HISTORY,
        repo,
        session: operator,
      }).dailyRedeployment.holdingsOverlap({});

    const notConfigured = await read();
    expect(notConfigured.holdings.names).toBeNull();
    expect(notConfigured.holdings.reason).toMatch(
      /^Could not read the held names: ./u
    );
    expect(notConfigured.ideas[1]).toMatchObject({
      alreadyHeld: null,
      beta: { status: "estimate" },
      correlation: {
        reason: notConfigured.holdings.reason,
        status: "no_estimate",
      },
    });

    monitorAnswers(async () => json(monitorSnapshot([], "down")));
    expect((await read(MONITOR)).holdings).toMatchObject({
      names: null,
      reason:
        "Could not read the held names: ibkr-monitor has no live IBKR positions",
    });
    // Without the history service each idea says so.
    expect(
      (
        await makeClient({
          repo,
          session: operator,
        }).dailyRedeployment.holdingsOverlap({})
      ).ideas[0]?.beta
    ).toMatchObject({
      reason: expect.stringMatching(/^SPY: ./u),
      status: "no_estimate",
    });
    // Old rows without a stock or option name say nothing about what is held now.
    monitorAnswers(async () =>
      json(monitorSnapshot([heldRow("1", "ES", "FUT")], "down"))
    );
    expect((await read(MONITOR)).holdings.names).toBeNull();
    // Live, but no IBKR data yet: an empty list is not "nothing held" either.
    const waiting = monitorSnapshot([]);
    monitorAnswers(async () =>
      json({ ...waiting, status: { ...waiting.status, dataAsOf: null } })
    );
    expect((await read(MONITOR)).holdings.names).toBeNull();
    // A time no Date can hold fails outside the typed monitor errors.
    monitorAnswers(async () =>
      json({ ...waiting, status: { ...waiting.status, serverTime: 9e15 } })
    );
    expect((await read(MONITOR)).holdings).toMatchObject({
      names: null,
      reason: "Could not read the held names: ibkr-monitor request failed",
    });
    // A live connection with no row is a real "nothing held"; old rows stay usable but marked.
    monitorAnswers(async () => json(monitorSnapshot([])));
    expect((await read(MONITOR)).holdings).toMatchObject({
      connected: true,
      names: 0,
    });
    monitorAnswers(async () =>
      json(monitorSnapshot([heldRow("1", "HELD")], "down"))
    );
    expect((await read(MONITOR)).holdings).toMatchObject({
      connected: false,
      names: 1,
    });
  });

  it("answers without any outside request when no plan is stored", async () => {
    const monitor = vi.fn(async () => json({}));
    monitorAnswers(monitor);
    const overlap = await makeClient({
      ibkrMonitor: MONITOR,
      repo: createInMemoryRepo(),
      session: operator,
    }).dailyRedeployment.holdingsOverlap({});
    expect(overlap).toMatchObject({ ideas: [], planDate: null });
    expect(monitor).not.toHaveBeenCalled();
  });

  it("refuses anonymous callers and API keys: the answer names held positions", async () => {
    const repo = await storedRepo();
    expect(
      await failure(
        makeClient({ repo, session: null }).dailyRedeployment.holdingsOverlap(
          {}
        )
      )
    ).toMatchObject({ code: "UNAUTHORIZED" });
    expect(
      await failure(
        makeClient({
          apiKeyAccess: "write",
          repo,
        }).dailyRedeployment.holdingsOverlap({})
      )
    ).toMatchObject({ code: "FORBIDDEN" });
  });
});
