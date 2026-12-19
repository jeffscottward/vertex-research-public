// @vitest-environment jsdom

import {
  type ApiClient,
  ECONOMIC_DASHBOARD_RESEARCH_ONLY_NOTE,
  type EconomicDashboardOutput,
  type EconomicDashboardPillar,
  type EconomicDashboardPillarId,
} from "@darkfactory/api";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  it,
  vi,
} from "vitest";

const runtime = vi.hoisted(() => ({
  client: null as ApiClient | null,
}));

vi.mock("@darkfactory/api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@darkfactory/api")>()),
  createApiClient: vi.fn(() => runtime.client as ApiClient),
}));

import MacroDashboardPage, {
  metadata as macroPageMetadata,
} from "../../app/(portal)/macro/page.tsx";
import {
  EconomicIndexChart,
  PillarMiniChart,
  PillarSparkline,
  SentimentVsSpyChart,
} from "./economic-dashboard-charts.tsx";
import {
  formatCalendarDayHeader,
  formatMonthLabel,
  formatOrdinal,
  formatShortDate,
  formatSignedInt,
  formatSignedPct,
  toneTextClass,
  toneToBadgeStatus,
  verdictToBadgeStatus,
} from "./economic-dashboard-format.ts";
import {
  createBrowserEconomicDashboardGateway,
  type EconomicDashboardGateway,
} from "./economic-dashboard-gateway.ts";
import {
  PillarDetailSheet,
  SentimentDetailSheet,
} from "./economic-dashboard-sheets.tsx";
import { EconomicDashboardWorkspace } from "./economic-dashboard-workspace.tsx";

const testGlobal = globalThis as typeof globalThis & {
  IS_REACT_ACT_ENVIRONMENT?: boolean;
};
const previousAct = testGlobal.IS_REACT_ACT_ENVIRONMENT;

beforeAll(() => {
  testGlobal.IS_REACT_ACT_ENVIRONMENT = true;
});

afterAll(() => {
  if (previousAct === undefined) {
    delete testGlobal.IS_REACT_ACT_ENVIRONMENT;
    return;
  }
  testGlobal.IS_REACT_ACT_ENVIRONMENT = previousAct;
});

const roots: Root[] = [];

afterEach(async () => {
  for (const root of roots.splice(0)) {
    await act(async () => root.unmount());
  }
  document.body.replaceChildren();
  window.history.replaceState(null, "", "/macro");
  runtime.client = null;
  vi.restoreAllMocks();
});

const flush = async () => {
  for (let i = 0; i < 15; i += 1) {
    await Promise.resolve();
  }
};

const renderNode = async (node: React.ReactNode) => {
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  roots.push(root);
  await act(async () => {
    root.render(node);
    await flush();
  });
  return host;
};

const makePillar = (
  id: EconomicDashboardPillarId,
  overrides: Partial<EconomicDashboardPillar> = {}
): EconomicDashboardPillar => ({
  baseEffects:
    id === "Growth"
      ? [
          {
            currentDisplay: "+6.2%",
            name: "Retail Sales",
            note: "Watch March comparison base.",
            watchMonth: "2027-03",
          },
          {
            currentDisplay: "+2.5%",
            name: "Real PCE",
            note: "Steady trajectory.",
            watchMonth: null,
          },
        ]
      : [],
  dataDirection: id === "Inflation" ? "Heating up" : "Slowing",
  dataTone: id === "Inflation" ? "negative" : "neutral",
  id,
  invertedForComposite: id === "Inflation",
  marketDirection: "Cooling",
  marketTone: "positive",
  momChange: id === "Inflation" ? -9 : 4,
  percentile: id === "Growth" ? 53 : id === "Inflation" ? 70 : 21,
  score: id === "Inflation" ? 62 : id === "Housing" ? 25 : 55,
  sections: [
    {
      groups: [
        {
          name: "Leading",
          rows: [
            {
              ageDays: 5,
              asOf: "2026-12-10",
              description: "Leading survey.",
              id: `${id.toLowerCase()}-lead`,
              latestDisplay: "9.1",
              name: `${id} Leading Composite`,
              priorDisplay: "12.0",
              seriesId: "LEAD_1",
              stale: false,
              trendLabel: "Falling",
              trendTone: "negative",
              unit: "index",
            },
          ],
        },
        {
          name: null,
          rows: [
            {
              ageDays: 95,
              asOf: null,
              description: "Stale reading.",
              id: `${id.toLowerCase()}-stale`,
              latestDisplay: "Not reported",
              name: `${id} Secondary Series`,
              priorDisplay: null,
              seriesId: "STALE_1",
              stale: true,
              trendLabel: "Flat",
              trendTone: "neutral",
              unit: "percent",
            },
          ],
        },
      ],
      note: "Official public releases.",
      title: "Economic data",
    },
  ],
  series24m: [
    { isInitial: false, month: "2026-10", score: 52 },
    { isInitial: false, month: "2026-11", score: 48 },
    { isInitial: true, month: "2026-12", score: 55 },
  ],
  sparkline12m: [45, 48, 52, null, 50, 55],
  staleCount: id === "Growth" ? 1 : id === "Housing" ? 2 : 0,
  statusLabel: id === "Inflation" ? "Accelerating" : "Decelerating",
  statusTone: id === "Inflation" ? "negative" : "positive",
  subtitle: `${id} activity and pricing`,
  summary: `${id} summary sentence.`,
  threeMonthChange: id === "Inflation" ? 5 : -3,
  title: id,
  verdict:
    id === "Inflation"
      ? "Divergent"
      : id === "Housing"
        ? "Insufficient data"
        : "Aligned",
  ...overrides,
});

const makeDashboard = (
  overrides: Partial<EconomicDashboardOutput> = {}
): EconomicDashboardOutput => ({
  asOf: "2026-12-18",
  calendar: {
    nextWeek: [
      {
        date: "2026-12-23",
        id: "next-1",
        lastDisplay: "2.5% y/y",
        name: "Core PCE",
        pillars: ["Inflation"],
        priorDisplay: null,
        source: "BEA / FRED",
        timeEt: "08:30",
        trendLabel: "Rising",
        trendTone: "negative",
        why: "Preferred Fed inflation gauge.",
      },
    ],
    nextWeekLabel: "Dec 21 – Dec 25",
    thisWeek: [
      {
        date: "2026-12-18",
        id: "this-1",
        lastDisplay: "6.2% y/y",
        name: "Retail Sales",
        pillars: ["Growth"],
        priorDisplay: "6.9% y/y",
        source: "Census / FRED",
        timeEt: "08:30",
        trendLabel: "Falling",
        trendTone: "negative",
        why: "Tracks U.S. consumer spending momentum.",
      },
      {
        date: "2026-12-18",
        id: "this-2",
        lastDisplay: "194K",
        name: "Jobless Claims",
        pillars: ["Labor"],
        priorDisplay: "196K",
        source: "DOL / FRED",
        timeEt: "08:30",
        trendLabel: "Falling",
        trendTone: "positive",
        why: "Weekly layoff pressure indicator.",
      },
    ],
    thisWeekLabel: "Dec 14 – Dec 18",
  },
  generatedAt: "2026-12-18T18:00:00.000Z",
  indexSeries: [
    {
      composite: 58,
      isInitial: false,
      month: "2026-09",
      pillars: {
        Growth: 60,
        Housing: 52,
        Inflation: 44,
        Labor: 62,
        Liquidity: 56,
      },
      spyClose: 680,
    },
    {
      composite: 47,
      isInitial: false,
      month: "2026-10",
      pillars: {
        Growth: 50,
        Housing: 45,
        Inflation: 55,
        Labor: 52,
        Liquidity: 43,
      },
      spyClose: 695,
    },
    {
      composite: 36,
      isInitial: false,
      month: "2026-11",
      pillars: {
        Growth: 42,
        Housing: 30,
        Inflation: 64,
        Labor: 45,
        Liquidity: 35,
      },
      spyClose: 710,
    },
    {
      composite: 39,
      isInitial: true,
      month: "2026-12",
      pillars: {
        Growth: 55,
        Housing: 25,
        Inflation: 62,
        Labor: 59,
        Liquidity: 37,
      },
      spyClose: 727.39,
    },
  ],
  pillars: [
    makePillar("Growth"),
    makePillar("Inflation"),
    makePillar("Labor"),
    makePillar("Housing"),
    makePillar("Liquidity", { score: null }),
  ],
  researchOnlyNote: ECONOMIC_DASHBOARD_RESEARCH_ONLY_NOTE,
  sentiment: {
    asOfWeek: "2026-12-11",
    change13w: -14,
    cohorts: [
      {
        description: "Household surveys and spending.",
        id: "main_street",
        inputs: [
          {
            asOf: "2026-12-01",
            description: "University of Michigan survey.",
            id: "umich",
            latestDisplay: "48.0",
            name: "Consumer sentiment",
            score: 12,
            stale: false,
            tone: "negative",
          },
          {
            asOf: null,
            description: "Stale input.",
            id: "quits",
            latestDisplay: "Not reported",
            name: "Quits rate",
            score: null,
            stale: true,
            tone: "neutral",
          },
        ],
        moodLabel: "Fear",
        moodTone: "negative",
        name: "Main Street",
        score: 44,
      },
      {
        description: "High-end spending proxy.",
        id: "top_1_pct",
        inputs: [],
        moodLabel: "Neutral",
        moodTone: "neutral",
        name: "Top 1%",
        score: 49,
      },
      {
        description: "Speculative retail beta.",
        id: "retail",
        inputs: [],
        moodLabel: "Fear",
        moodTone: "negative",
        name: "Retail investors",
        score: 32,
      },
      {
        description: "Institutional positioning.",
        id: "institutions",
        inputs: [],
        moodLabel: "Insufficient data",
        moodTone: "neutral",
        name: "Institutions",
        score: null,
      },
    ],
    gaps: [
      {
        id: "k_gap",
        interpretation: "Main Street and top-income groups feel similar.",
        name: "K-gap (Top 1% − Main St.)",
        value: 5,
      },
      {
        id: "smart_money_gap",
        interpretation: "Not enough data to compute smart-money gap.",
        name: "Smart-money gap (Inst. − Retail)",
        value: null,
      },
    ],
    moodLabel: "Fear",
    moodTone: "negative",
    percentile: 5,
    score: 37,
    series2y: [
      { sentiment: 55, spyClose: 610, weekEnd: "2026-11-20" },
      { sentiment: 48, spyClose: null, weekEnd: "2026-11-27" },
      { sentiment: 43, spyClose: 690, weekEnd: "2026-12-04" },
      { sentiment: 37, spyClose: 727, weekEnd: "2026-12-11" },
    ],
    trendSummary: "Falling toward fear over the last 3 months.",
    wowChange: -6,
  },
  sourceNotices: [],
  spyTrend: {
    currentSignal: "Bearish",
    days: 50,
    lastPrice: 727.39,
    pctChange: -3.75,
    sinceDate: "2026-10-30",
    startPrice: 755.72,
    weekly: [
      { close: 680, date: "2026-09-18", signal: "Pre-history" },
      { close: 710, date: "2026-10-16", signal: "Bullish" },
      { close: 755.72, date: "2026-10-30", signal: "Bearish" },
      { close: 727.39, date: "2026-12-18", signal: "Bearish" },
    ],
  },
  status: "ready",
  summary: {
    biggestMoves: [
      { favorable: true, momChange: -9, pillar: "Inflation" },
      { favorable: false, momChange: -4, pillar: "Housing" },
    ],
    headline:
      "Official macro data says growth is slowing while market pricing says inflation is cooling.",
    indexLabel: "Contraction",
    indexScore: 39,
    isInitial: true,
    latestMonth: "2026-12",
    momChange: 3,
    policyStrip: {
      fedPolicy: {
        detail: "2Y minus Fed Funds +0.80%",
        label: "Hawkish",
        sinceDate: null,
        tone: "negative",
      },
      fiscalPolicy: {
        detail: "12M deficit widening",
        label: "Expansionary",
        sinceDate: null,
        tone: "positive",
      },
      riskTolerance: {
        detail: "Defensive ratios leading",
        label: "Risk-off",
        sinceDate: null,
        tone: "negative",
      },
      spyTrend: {
        detail: "Below 200-day SMA",
        label: "Bearish",
        sinceDate: "2026-10-30",
        tone: "negative",
      },
    },
    priorScore: 36,
    regime: "Disinflation",
    streakDirection: "below",
    streakMonths: 4,
    threeMonthsAgoScore: 47,
  },
  ...overrides,
});

describe("economic-dashboard-format", () => {
  it("formats tones, verdicts, signed numbers, ordinals, and dates", () => {
    expect(toneToBadgeStatus("positive")).toBe("success");
    expect(toneToBadgeStatus("negative")).toBe("destructive");
    expect(toneToBadgeStatus("neutral")).toBe("neutral");

    expect(toneTextClass("positive")).toBe("text-success");
    expect(toneTextClass("negative")).toBe("text-destructive");
    expect(toneTextClass("neutral")).toBe("text-muted-foreground");

    expect(verdictToBadgeStatus("Aligned")).toBe("success");
    expect(verdictToBadgeStatus("Divergent")).toBe("warning");
    expect(verdictToBadgeStatus("Insufficient data")).toBe("neutral");

    expect(formatSignedInt(null)).toBe("Not enough data");
    expect(formatSignedInt(5)).toBe("+5");
    expect(formatSignedInt(-3)).toBe("-3");
    expect(formatSignedInt(0)).toBe("0");

    expect(formatSignedPct(null)).toBe("Not enough data");
    expect(formatSignedPct(2.5)).toBe("+2.50%");
    expect(formatSignedPct(-1.25)).toBe("-1.25%");

    expect(formatOrdinal(null)).toBe("Not enough data");
    expect(formatOrdinal(1)).toBe("1st");
    expect(formatOrdinal(2)).toBe("2nd");
    expect(formatOrdinal(3)).toBe("3rd");
    expect(formatOrdinal(4)).toBe("4th");
    expect(formatOrdinal(11)).toBe("11th");
    expect(formatOrdinal(12)).toBe("12th");
    expect(formatOrdinal(13)).toBe("13th");
    expect(formatOrdinal(21)).toBe("21st");

    expect(formatMonthLabel(null)).toBe("No monthly data");
    expect(formatMonthLabel("2026-12")).toBe("Dec 2026");
    expect(formatMonthLabel("bad")).toBe("bad");

    expect(formatShortDate(null)).toBe("Not reported");
    expect(formatShortDate("2026-10-30")).toBe("Oct 30, 2026");
    expect(formatShortDate("bad")).toBe("bad");

    expect(formatCalendarDayHeader("2026-12-18")).toBe("Fri, Dec 18");
    expect(formatCalendarDayHeader("bad")).toBe("bad");
  });
});

describe("economic-dashboard-gateway", () => {
  it("lazily constructs the browser ApiClient and calls economicDashboard.get", async () => {
    const sample = makeDashboard();
    const getMock = vi.fn(async () => sample);
    runtime.client = {
      economicDashboard: { get: getMock },
    } as unknown as ApiClient;

    const gw = createBrowserEconomicDashboardGateway();
    const first = await gw.get();
    const second = await gw.get();

    expect(first).toBe(sample);
    expect(second).toBe(sample);
    expect(getMock).toHaveBeenCalledTimes(2);
    expect(getMock).toHaveBeenCalledWith({});
  });
});

describe("economic-dashboard-charts", () => {
  it("renders empty states and edge cases across all 4 chart components", async () => {
    const host = await renderNode(
      <div>
        <EconomicIndexChart indexSeries={[]} range="24" spyWeekly={[]} />
        <EconomicIndexChart
          indexSeries={[
            {
              composite: 92,
              isInitial: false,
              month: "2026-12",
              pillars: {
                Growth: 92,
                Housing: 92,
                Inflation: 10,
                Labor: 92,
                Liquidity: 92,
              },
              spyClose: null,
            },
          ]}
          range="0"
          spyWeekly={[
            { close: 500, date: "2026-12-04", signal: "Bullish" },
            { close: 510, date: "2026-12-11", signal: "Pre-history" },
          ]}
        />
        <EconomicIndexChart
          indexSeries={Array.from({ length: 10 }, (_, idx) => ({
            composite: idx === 0 ? 55 : 42 + idx,
            isInitial: idx === 9,
            month:
              idx === 0 ? "bad" : `2026-${String(idx + 1).padStart(2, "0")}`,
            pillars: {
              Growth: 50,
              Housing: 50,
              Inflation: 50,
              Labor: 50,
              Liquidity: 50,
            },
            spyClose: 600 + idx * 5,
          }))}
          range="0"
          spyWeekly={[]}
        />
        <PillarSparkline inverted={false} label="Growth" values={[50, null]} />
        <PillarSparkline
          inverted={true}
          label="Inflation"
          values={[60, 58, null, 55, 52]}
        />
        <PillarSparkline
          inverted={false}
          label="Housing"
          values={[55, null, 45]}
        />
        <PillarMiniChart inverted={false} pillarName="Growth" series={[]} />
        <PillarMiniChart
          inverted={true}
          pillarName="Inflation"
          series={[
            { isInitial: false, month: "2026-09", score: 60 },
            { isInitial: false, month: "2026-10", score: 58 },
            { isInitial: false, month: "2026-11", score: 62 },
            { isInitial: true, month: "2026-12", score: 44 },
          ]}
        />
        <SentimentVsSpyChart
          series={[{ sentiment: 45, spyClose: 500, weekEnd: "2026-12-11" }]}
        />
        <SentimentVsSpyChart
          series={[
            { sentiment: 45, spyClose: null, weekEnd: "2026-11-27" },
            { sentiment: 48, spyClose: 0, weekEnd: "2026-12-04" },
          ]}
        />
        <SentimentVsSpyChart
          series={[
            { sentiment: 42, spyClose: 500, weekEnd: "2026-10-02" },
            { sentiment: 43, spyClose: 505, weekEnd: "2026-10-09" },
            { sentiment: 44, spyClose: 510, weekEnd: "2026-10-16" },
            { sentiment: 45, spyClose: null, weekEnd: "2026-10-23" },
            { sentiment: 46, spyClose: 515, weekEnd: "2026-10-30" },
            { sentiment: 48, spyClose: 520, weekEnd: "2026-11-06" },
            { sentiment: 50, spyClose: 530, weekEnd: "2026-11-13" },
            { sentiment: 54, spyClose: 540, weekEnd: "2026-11-20" },
            { sentiment: 56, spyClose: 545, weekEnd: "2026-11-27" },
            { sentiment: 58, spyClose: 550, weekEnd: "2026-12-04" },
          ]}
        />
      </div>
    );

    expect(
      host.querySelector('[data-chart="economic-index-empty"]')
    ).not.toBeNull();
    expect(host.querySelector('[data-chart="economic-index"]')).not.toBeNull();
    expect(host.textContent).toContain("No trend");
    expect(
      host.querySelector('[data-chart="pillar-mini-empty"]')
    ).not.toBeNull();
    expect(host.querySelector('[data-chart="pillar-mini"]')).not.toBeNull();
    expect(host.querySelector('[data-chart="sentiment-empty"]')).not.toBeNull();
    expect(
      host.querySelector('[data-chart="sentiment-vs-spy"]')
    ).not.toBeNull();
  });
});

describe("economic-dashboard-sheets", () => {
  it("handles null pillar, copy link success/failure/missing clipboard, and full data toggles", async () => {
    const pillar = makePillar("Growth", { score: null, staleCount: 2 });
    const sentiment = makeDashboard().sentiment;
    const onClose = vi.fn();

    const emptyHost = await renderNode(
      <div>
        <PillarDetailSheet onClose={onClose} open={true} pillar={null} />
        <PillarDetailSheet onClose={onClose} open={true} pillar={undefined} />
      </div>
    );
    expect(emptyHost.textContent).toBe("");

    // Missing clipboard path
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: undefined,
    });
    const host = await renderNode(
      <div>
        <PillarDetailSheet onClose={onClose} open={true} pillar={pillar} />
        <SentimentDetailSheet
          onClose={onClose}
          open={true}
          sentiment={{ ...sentiment, asOfWeek: null, score: null }}
        />
      </div>
    );

    const copyButtons = host.querySelectorAll<HTMLButtonElement>(
      '[data-action="copy-sheet-link"]'
    );
    expect(copyButtons.length).toBe(2);
    await act(async () => {
      copyButtons[0]?.click();
      await flush();
    });
    expect(copyButtons[0]?.textContent).toContain("Copy link");

    // Rejected clipboard writeText path
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText: vi.fn(() => Promise.reject(new Error("denied"))) },
    });
    await act(async () => {
      copyButtons[0]?.click();
      await flush();
    });
    expect(copyButtons[0]?.textContent).toContain("Copy link");

    // Resolved clipboard writeText path
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText: vi.fn(() => Promise.resolve()) },
    });
    await act(async () => {
      copyButtons[0]?.click();
      await flush();
    });
    expect(copyButtons[0]?.textContent).toContain("Copied");

    // Toggle pillar full data + sentiment inputs
    const togglePillar = host.querySelector<HTMLButtonElement>(
      '[data-action="toggle-pillar-full-data"]'
    );
    const toggleInputs = host.querySelector<HTMLButtonElement>(
      '[data-action="toggle-sentiment-inputs"]'
    );
    await act(async () => {
      togglePillar?.click();
      toggleInputs?.click();
      await flush();
    });
    expect(host.querySelector('[data-slot="pillar-full-data"]')).not.toBeNull();
    expect(
      host.querySelector('[data-slot="sentiment-inputs-tables"]')
    ).not.toBeNull();
    expect(host.textContent).toContain("2 indicators in this pillar");
    expect(host.textContent).toContain("No score");

    // Toggle closed again
    await act(async () => {
      togglePillar?.click();
      toggleInputs?.click();
      await flush();
    });
    expect(host.querySelector('[data-slot="pillar-full-data"]')).toBeNull();
    expect(
      host.querySelector('[data-slot="sentiment-inputs-tables"]')
    ).toBeNull();
  });
});

describe("EconomicDashboardWorkspace", () => {
  it("renders ready state, interacts with range, notes, scorecard drawer, sentiment drawer, calendar, and hash deep links", async () => {
    const data = makeDashboard({
      sourceNotices: ["FRED feed refreshed 2m ago."],
      status: "partial",
    });
    const gateway: EconomicDashboardGateway = {
      get: vi.fn(async () => data),
    };

    window.history.replaceState(null, "", "/macro#detail-growth");
    const host = await renderNode(
      <EconomicDashboardWorkspace gateway={gateway} />
    );

    expect(host.querySelector('[data-macro-status="Partial"]')).not.toBeNull();
    expect(host.querySelector('[data-slot="source-notices"]')).not.toBeNull();
    expect(host.querySelector('[data-sheet="pillar-Growth"]')).not.toBeNull();
    expect(host.querySelector('[data-testid="index-score"]')?.textContent).toBe(
      "39"
    );
    expect(
      host.querySelector('[data-slot="research-only-note"]')?.textContent
    ).toBe(ECONOMIC_DASHBOARD_RESEARCH_ONLY_NOTE);

    // Close drawer via backdrop -> clears #detail-growth hash
    const backdrop = host.querySelector<HTMLButtonElement>(
      '[data-slot="terminal-drawer-backdrop"]'
    );
    await act(async () => {
      backdrop?.click();
      await flush();
    });
    expect(window.location.hash).toBe("");
    expect(host.querySelector('[data-sheet="pillar-Growth"]')).toBeNull();

    // Open Inflation drawer from scorecard row
    const inflationRow = host.querySelector<HTMLButtonElement>(
      '[data-pillar-row="Inflation"]'
    );
    await act(async () => {
      inflationRow?.click();
      await flush();
    });
    expect(window.location.hash).toBe("#detail-inflation");
    expect(
      host.querySelector('[data-sheet="pillar-Inflation"]')
    ).not.toBeNull();

    // Switch via hashchange event to sentiment drawer and then non-detail hash
    await act(async () => {
      window.location.hash = "#detail-sentiment";
      window.dispatchEvent(new HashChangeEvent("hashchange"));
      await flush();
    });
    expect(host.querySelector('[data-sheet="sentiment"]')).not.toBeNull();

    await act(async () => {
      window.location.hash = "#calendar";
      window.dispatchEvent(new HashChangeEvent("hashchange"));
      await flush();
    });
    expect(host.querySelector('[data-sheet="sentiment"]')).toBeNull();

    // Close when hash is #calendar does not wipe non-detail hash
    const openSentiment = host.querySelector<HTMLButtonElement>(
      '[data-action="open-sentiment-detail"]'
    );
    await act(async () => {
      openSentiment?.click();
      await flush();
    });
    expect(window.location.hash).toBe("#detail-sentiment");
    window.history.replaceState(null, "", "/macro#index");
    await act(async () => {
      host
        .querySelector<HTMLButtonElement>(
          '[data-slot="terminal-drawer-backdrop"]'
        )
        ?.click();
      await flush();
    });
    expect(window.location.hash).toBe("#index");

    // Range pills
    const maxPill = host.querySelector<HTMLButtonElement>('[data-value="0"]');
    await act(async () => {
      maxPill?.click();
      await flush();
    });
    expect(maxPill?.getAttribute("aria-pressed")).toBe("true");

    // Methodology notes toggle
    const indexNotesBtn = host.querySelector<HTMLButtonElement>(
      '[data-notes-toggle="index"]'
    );
    await act(async () => {
      indexNotesBtn?.click();
      await flush();
    });
    expect(host.querySelector('[data-notes-body="index"]')).not.toBeNull();
    await act(async () => {
      indexNotesBtn?.click();
      await flush();
    });
    expect(host.querySelector('[data-notes-body="index"]')).toBeNull();

    // Calendar expand / collapse + switch to Next week
    const calRow = host.querySelector<HTMLButtonElement>(
      '[data-calendar-row="this-1"]'
    );
    await act(async () => {
      calRow?.click();
      await flush();
    });
    expect(host.querySelector('[data-calendar-why="this-1"]')).not.toBeNull();
    await act(async () => {
      calRow?.click();
      await flush();
    });
    expect(host.querySelector('[data-calendar-why="this-1"]')).toBeNull();

    const nextWeekPill = host.querySelector<HTMLButtonElement>(
      '[data-value="next"]'
    );
    await act(async () => {
      nextWeekPill?.click();
      await flush();
    });
    expect(host.textContent).toContain("Core PCE");
  });

  it("covers ready expansion/neutral/null summary fields, empty calendar, and unavailable state", async () => {
    const neutralData = makeDashboard({
      calendar: {
        nextWeek: [],
        nextWeekLabel: "Dec 21 – Dec 25",
        thisWeek: [],
        thisWeekLabel: "Dec 14 – Dec 18",
      },
      sentiment: {
        ...makeDashboard().sentiment,
        asOfWeek: null,
        score: null,
      },
      spyTrend: {
        currentSignal: "Insufficient data",
        days: null,
        lastPrice: null,
        pctChange: null,
        sinceDate: null,
        startPrice: null,
        weekly: [],
      },
      status: "ready",
      summary: {
        ...makeDashboard().summary,
        biggestMoves: [],
        indexLabel: "Expansion",
        indexScore: null,
        isInitial: false,
        priorScore: null,
        regime: "Goldilocks",
        streakDirection: "above",
        streakMonths: 3,
        threeMonthsAgoScore: null,
      },
    });
    const host1 = await renderNode(
      <EconomicDashboardWorkspace
        gateway={{ get: vi.fn(async () => neutralData) }}
      />
    );
    expect(host1.querySelector('[data-macro-status="Ready"]')).not.toBeNull();
    expect(host1.textContent).toContain("above 50 for 3 mo.");
    expect(host1.textContent).toContain("No scheduled releases");
    expect(host1.querySelector('[data-slot="biggest-moves"]')).toBeNull();

    const at50Data = makeDashboard({
      summary: {
        ...makeDashboard().summary,
        indexLabel: "Neutral",
        streakDirection: "neutral",
        streakMonths: 1,
      },
    });
    const host2 = await renderNode(
      <EconomicDashboardWorkspace
        gateway={{ get: vi.fn(async () => at50Data) }}
      />
    );
    expect(host2.textContent).toContain("at 50 for 1 mo.");

    const noneStreakData = makeDashboard({
      status: "no_data",
      summary: {
        ...makeDashboard().summary,
        streakDirection: "none",
        streakMonths: 0,
      },
    });
    const reloadSpy = vi.fn(async () => noneStreakData);
    const host3 = await renderNode(
      <EconomicDashboardWorkspace gateway={{ get: reloadSpy }} />
    );
    expect(
      host3.querySelector('[data-macro-status="No series"]')
    ).not.toBeNull();
    expect(host3.textContent).toContain("Economic series not populated");

    // Click Refresh button inside empty state and header
    const refreshButtons = [...host3.querySelectorAll("button")].filter((b) =>
      b.textContent?.includes("Refresh")
    );
    expect(refreshButtons.length).toBeGreaterThanOrEqual(2);
    await act(async () => {
      refreshButtons[0]?.click();
      refreshButtons[1]?.click();
      await flush();
    });
    expect(reloadSpy.mock.calls.length).toBeGreaterThanOrEqual(2);
  });

  it("handles loading, forbidden, error + retry, unmount race, and page metadata", async () => {
    expect(macroPageMetadata.title).toBe("Economic dashboard");

    // Forbidden
    const hostForbidden = await renderNode(
      <EconomicDashboardWorkspace
        gateway={{
          get: vi.fn(() => Promise.reject({ code: "FORBIDDEN", status: 403 })),
        }}
      />
    );
    expect(
      hostForbidden.querySelector('[data-macro-status="Restricted"]')
    ).not.toBeNull();
    expect(
      hostForbidden.querySelector('[data-operator-access="required"]')
    ).not.toBeNull();

    // Error + retry
    let fail = true;
    const retryGateway: EconomicDashboardGateway = {
      get: vi.fn(async () => {
        if (fail) {
          throw new Error("Upstream timeout");
        }
        return makeDashboard({
          summary: {
            ...makeDashboard().summary,
            streakDirection: "none",
            streakMonths: 0,
          },
        });
      }),
    };
    const hostErr = await renderNode(
      <EconomicDashboardWorkspace gateway={retryGateway} />
    );
    expect(hostErr.querySelector('[data-macro-status="Error"]')).not.toBeNull();
    fail = false;
    const retryBtn = [...hostErr.querySelectorAll("button")].find((b) =>
      b.textContent?.includes("Try again")
    );
    await act(async () => {
      retryBtn?.click();
      await flush();
    });
    expect(hostErr.querySelector('[data-macro-status="Ready"]')).not.toBeNull();

    // Unmount while pending (both resolve and reject paths ignored cleanly)
    let resolveLate: ((v: EconomicDashboardOutput) => void) | undefined;
    const hostPending1 = await renderNode(
      <EconomicDashboardWorkspace
        gateway={{
          get: () =>
            new Promise((resolve) => {
              resolveLate = resolve;
            }),
        }}
      />
    );
    expect(
      hostPending1.querySelector('[data-slot="economic-dashboard-loading"]')
    ).not.toBeNull();
    const pendingRoot1 = roots.pop();
    await act(async () => pendingRoot1?.unmount());
    await act(async () => {
      resolveLate?.(makeDashboard());
      await flush();
    });

    let rejectLate: ((e: unknown) => void) | undefined;
    await renderNode(
      <EconomicDashboardWorkspace
        gateway={{
          get: () =>
            new Promise((_resolve, reject) => {
              rejectLate = reject;
            }),
        }}
      />
    );
    const pendingRoot2 = roots.pop();
    await act(async () => pendingRoot2?.unmount());
    await act(async () => {
      rejectLate?.(new Error("late failure"));
      await flush();
    });

    // Default gateway via MacroDashboardPage
    runtime.client = {
      economicDashboard: { get: vi.fn(async () => makeDashboard()) },
    } as unknown as ApiClient;
    const pageHost = await renderNode(<MacroDashboardPage />);
    expect(
      pageHost.querySelector('[data-workspace="economic-dashboard"]')
    ).not.toBeNull();
  });
});
