// @vitest-environment jsdom
import {
  BasketSchema,
  BasketValuationSchema,
  MarketNewsWatchlistOutputSchema,
  PickListProposalSchema,
  PickListSchema,
  PickListScreenSchema,
  PriceAlertListOutputSchema,
  ResearchPaperSchema,
  ResearchReportDatasetOutputSchema,
  ResearchReportsListOutputSchema,
  ResearchReportTechnicalsOutputSchema,
  ResearchScreenStatusOutputSchema,
  WatchlistItemSchema,
} from "@darkfactory/api";
import {
  VertexResearchChatListThreadsOutputSchema,
  VertexResearchChatReadTranscriptPageOutputSchema,
  VertexResearchChatRosterOutputSchema,
} from "@darkfactory/api/vertex";
import { act } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

// The vendor chat surface needs a Copilot runtime; the lab test keeps everything around it real.
vi.mock("@copilotkit/react-core/v2", () => ({ CopilotChatView: () => null }));

import {
  LAB_BASKETS,
  LAB_PAPERS,
  LAB_PICK_LIST_PROPOSAL,
  LAB_PICK_LISTS,
  LAB_PRICE_ALERTS,
  LAB_RESEARCH_REPORTS,
  LAB_RESEARCH_ROSTER,
  LAB_RESEARCH_SCREEN,
  LAB_RESEARCH_THREAD_ID,
  LAB_RESEARCH_THREAD_PAGE,
  LAB_WATCHLIST,
  labBasketValuation,
  labMarketNews,
  labPickListScreen,
  labResearchDataset,
  labResearchTechnicals,
  labResearchTranscript,
} from "../fixtures/research.ts";
import { mountLab, unmountLab } from "../test-support.tsx";
import { RESEARCH_LAB_ENTRIES } from "./research.tsx";

afterEach(async () => {
  await unmountLab();
});

const entry = (id: string) => {
  const found = RESEARCH_LAB_ENTRIES.find((item) => item.id === id);
  if (found === undefined) throw new Error(`Missing lab entry ${id}`);
  return found;
};

const render = async (id: string, query = ""): Promise<HTMLElement> => {
  const host = await mountLab(entry(id).render(new URLSearchParams(query)));
  await vi.waitFor(() => expect(host.querySelector("h1")).not.toBeNull());
  return host;
};

describe("flow lab entry", () => {
  it("shows the failed breaks of the NQ fixture", async () => {
    const host = await render("flow");
    const nq = host.querySelector<HTMLButtonElement>(
      '[data-flow-symbol] [data-pill-value="NQ"]'
    );
    await act(async () => nq?.click());
    const depth = host.querySelector<HTMLButtonElement>(
      '[data-flow-tab="depth"]'
    );
    await act(async () => depth?.click());
    expect(host.querySelectorAll("[data-flow-failed-breaks-row]")).toHaveLength(
      3
    );
  });
});

describe("research lab fixtures", () => {
  it("match the API output schemas", () => {
    expect(() => {
      VertexResearchChatRosterOutputSchema.parse(LAB_RESEARCH_ROSTER);
      VertexResearchChatListThreadsOutputSchema.parse(LAB_RESEARCH_THREAD_PAGE);
      VertexResearchChatReadTranscriptPageOutputSchema.parse(
        labResearchTranscript(LAB_RESEARCH_THREAD_ID)
      );
      ResearchReportsListOutputSchema.parse(LAB_RESEARCH_REPORTS);
      ResearchReportTechnicalsOutputSchema.parse(labResearchTechnicals("SPY"));
      ResearchScreenStatusOutputSchema.parse(LAB_RESEARCH_SCREEN);
      ResearchReportDatasetOutputSchema.parse(
        labResearchDataset("NVDA", "news")
      );
      for (const item of LAB_WATCHLIST) WatchlistItemSchema.parse(item);
      PriceAlertListOutputSchema.parse(LAB_PRICE_ALERTS);
      MarketNewsWatchlistOutputSchema.parse(labMarketNews(24));
      for (const basket of LAB_BASKETS) {
        BasketSchema.parse(basket);
        BasketValuationSchema.parse(labBasketValuation(basket.id));
      }
      for (const paper of LAB_PAPERS) ResearchPaperSchema.parse(paper);
      for (const list of LAB_PICK_LISTS) {
        PickListSchema.parse(list);
        PickListScreenSchema.parse(labPickListScreen(list.id));
      }
      PickListProposalSchema.parse(LAB_PICK_LIST_PROPOSAL);
    }).not.toThrow();
  });

  it("values an unknown basket id as the first basket", () => {
    expect(labBasketValuation("missing").basket.symbol).toBe("DEMOAI");
  });
});

describe("research lab entries", () => {
  it("opens the research chat on the fake thread", async () => {
    const host = await render("research");
    await vi.waitFor(() =>
      expect(host.textContent).toContain(
        "Demo: SPY breadth vs. QQQ concentration"
      )
    );
    expect(host.querySelector("h1")?.textContent).toBe("Research");
    expect(host.textContent).toContain("demo-capital-research");
  });

  it("lists the fake dossiers", async () => {
    const host = await render("research-reports");
    expect(host.querySelector("h1")?.textContent).toBe("Research dossiers");
    await vi.waitFor(() =>
      expect(host.textContent).toContain("Demo GPU maker dossier")
    );
  });

  it("shows the fake research screen", async () => {
    const host = await render("research-screen");
    expect(host.querySelector("h1")?.textContent).toBe("Research screen");
    await vi.waitFor(() =>
      expect(host.textContent).toContain("No current data")
    );
    expect(
      host.querySelector('[data-slot="page-status"]')?.textContent
    ).toContain("Scheduler running");
  });

  it("opens the dossier from ?id= and defaults to SPY", async () => {
    const nvda = await render("research-report", "id=nvda");
    expect(nvda.querySelector("h1")?.textContent).toBe("NVDA dossier");
    await vi.waitFor(() =>
      expect(nvda.textContent).toContain("Fictional fundamentals summary")
    );
    await unmountLab();
    const spy = await render("research-report");
    expect(spy.querySelector("h1")?.textContent).toBe("SPY dossier");
  });

  it("shows the payoff lab with synthetic strategies on the Options analysis tab", async () => {
    const host = await render("research-report");
    const tab = [...host.querySelectorAll<HTMLElement>('[role="tab"]')].find(
      (element) => element.textContent === "Options analysis"
    );
    await act(async () => tab?.click());
    await vi.waitFor(() =>
      expect(
        host
          .querySelector("[data-payoff-lab]")
          ?.getAttribute("data-payoff-lab-state")
      ).toBe("ready")
    );
    expect(host.querySelector("[data-payoff-lab-counts]")?.textContent).toBe(
      "9 stored rows = 7 drawable (7 lines) + 1 not drawable + 1 not shown."
    );
    expect(host.querySelectorAll("[data-payoff-line]")).toHaveLength(5);
  });

  it("shows the technicals panels on the Technicals tab", async () => {
    const host = await render("research-report");
    const tab = [...host.querySelectorAll<HTMLElement>('[role="tab"]')].find(
      (element) => element.textContent === "Technicals"
    );
    await act(async () => tab?.click());
    await vi.waitFor(() =>
      expect(host.querySelector("[data-technicals]")).not.toBeNull()
    );
  });

  it("shows the fake watchlist and basket rows", async () => {
    const host = await render("watchlist");
    expect(host.querySelector("h1")?.textContent).toBe("Watchlist");
    await vi.waitFor(() => {
      expect(host.textContent).toContain("Demo: hedge sleeve");
      expect(host.textContent).toContain("Demo AI leaders");
    });
  });

  it("shows the fake price alerts", async () => {
    const host = await render("price-alerts");
    expect(host.querySelector("h1")?.textContent).toBe("Price alerts");
    await vi.waitFor(() =>
      expect(host.textContent).toContain("Demo: protective stop")
    );
  });

  it("shows the fake news", async () => {
    const host = await render("news");
    expect(host.querySelector("h1")?.textContent).toBe("News monitor");
    await vi.waitFor(() =>
      expect(host.textContent).toContain("beats fictional estimates")
    );
  });

  it("loads bars and positions when a watchlist analysis tab opens", async () => {
    const host = await render("watchlist");
    await vi.waitFor(() =>
      expect(host.textContent).toContain("Demo AI leaders")
    );
    const tab = [...host.querySelectorAll<HTMLElement>('[role="tab"]')].find(
      (item) => item.textContent === "Exposure"
    );
    if (tab === undefined) throw new Error("Missing Exposure tab");
    await act(async () => {
      tab.click();
    });
    await vi.waitFor(() =>
      expect(
        host.querySelector('[role="tabpanel"]:not([hidden]) [aria-busy="true"]')
      ).toBeNull()
    );
    expect(
      host.querySelector(
        '[role="tabpanel"]:not([hidden]) [data-operator-access="required"]'
      )
    ).toBeNull();
    await vi.waitFor(() =>
      expect(
        host.querySelectorAll('[role="tabpanel"]:not([hidden]) tr[data-arc]')
          .length
      ).toBeGreaterThan(0)
    );
  });

  it("shows the fake calendar", async () => {
    const host = await render("calendar");
    expect(host.querySelector("h1")?.textContent).toBe("Calendar");
    await vi.waitFor(() => {
      expect(
        host.querySelector('[data-calendar-source="economic"]')
      ).not.toBeNull();
      expect(
        host.querySelector('[data-calendar-source="earnings"]')
      ).not.toBeNull();
    });
  });

  it("opens the basket from ?symbol=", async () => {
    const host = await render("baskets", "symbol=demomtl");
    expect(host.querySelector("h1")?.textContent).toBe("Baskets");
    await vi.waitFor(() => expect(host.textContent).toContain("SLV"));
  });

  it("shows the fake pick lists", async () => {
    const host = await render("pick-lists");
    expect(host.querySelector("h1")?.textContent).toBe("Pick lists");
    await vi.waitFor(() =>
      expect(host.textContent).toContain("Demo pick list")
    );
    const screen = [...host.querySelectorAll("button")].find((item) =>
      item.textContent?.includes("Run screen")
    );
    await act(async () => screen?.click());
    await vi.waitFor(() =>
      expect(host.textContent).toContain("close 80.00 < EMA20 85.00")
    );
  });

  it("shows the fake papers", async () => {
    const host = await render("papers");
    expect(host.querySelector("h1")?.textContent).toBe("Papers");
    await vi.waitFor(() =>
      expect(host.textContent).toContain("Demo: Time-series momentum")
    );
  });

  it("shows the fictional play with its legs and defined risk", async () => {
    const host = await render("plays");
    expect(host.querySelector("h1")?.textContent).toBe("Plays");
    await vi.waitFor(() => expect(host.textContent).toContain("MOCKX"));
    expect(host.querySelectorAll("[data-play-leg]")).toHaveLength(2);
    expect(host.textContent).toContain("Defined risk");
  });

  it("shows the fictional flow snapshot with its as-of stamp across the 4 flow desk tabs", async () => {
    const host = await render("flow");
    expect(host.querySelector("h1")?.textContent).toBe("Flow");
    const openTab = async (
      id: "overview" | "depth" | "options" | "snapshot"
    ) => {
      const btn = host.querySelector<HTMLButtonElement>(
        `[data-flow-tab="${id}"]`
      );
      await act(async () => btn?.click());
    };
    // Overview tab (default): FlowControlPanel (3 sides, deep trades, absorption).
    await vi.waitFor(() =>
      expect(host.querySelectorAll("[data-flow-control-side]")).toHaveLength(3)
    );
    expect(host.querySelectorAll("[data-flow-deep-trades]")).toHaveLength(1);
    expect(host.querySelector('[data-flow-deep-trades="ES"]')).not.toBeNull();
    expect(host.querySelectorAll("[data-flow-deep-trade]")).toHaveLength(14);
    expect(host.querySelectorAll("[data-flow-absorption]")).toHaveLength(2);

    // Snapshot Tables tab: as-of stamp, 4 sources, chart, and fictional lab notice.
    await openTab("snapshot");
    await vi.waitFor(() =>
      expect(host.querySelector("[data-flow-as-of]")?.textContent).toContain(
        "As of Oct 30, 4:00 PM EDT"
      )
    );
    expect(host.querySelectorAll("[data-flow-source]")).toHaveLength(4);
    expect(host.querySelector("[data-flow-chart]")).not.toBeNull();
    expect(host.textContent).toContain("Fictional lab data");

    // Depth & Tape tab: Live DOM ladder + trade bubbles.
    await openTab("depth");
    await vi.waitFor(() =>
      expect(host.querySelector('[data-live-dom-panel="ES"]')).not.toBeNull()
    );
    expect(host.querySelector("[data-live-dom-table]")).not.toBeNull();
    await vi.waitFor(() =>
      expect(host.querySelector("[data-flow-trade-bubbles-svg]")).not.toBeNull()
    );
    expect(
      host.querySelectorAll("[data-flow-trade-bubble]").length
    ).toBeGreaterThan(0);

    // Options & GEX tab: hedging pressure, put/call ratio, strike heatmap, option bubbles, off-exchange.
    await openTab("options");
    await vi.waitFor(() =>
      expect(
        host
          .querySelector("[data-flow-hedging]")
          ?.getAttribute("data-flow-hedging-state")
      ).toBe("response")
    );
    expect(host.querySelectorAll("[data-flow-hedging-line]")).toHaveLength(4);
    expect(host.querySelector("[data-flow-hedging-unread]")).not.toBeNull();
    expect(
      host.querySelector("[data-flow-hedging-header]")?.textContent
    ).toContain("Incomplete: prints of 11:10–11:25 ET not read yet");
    await vi.waitFor(() =>
      expect(
        host
          .querySelector("[data-flow-pcr]")
          ?.getAttribute("data-flow-pcr-state")
      ).toBe("response")
    );
    expect(
      host.querySelector("[data-flow-pcr-chart='session']")
    ).not.toBeNull();
    expect(host.querySelector("[data-flow-pcr-parity]")).not.toBeNull();
    expect(host.querySelector("[data-flow-pcr-unread]")).not.toBeNull();
    expect(host.querySelector("[data-flow-pcr-header]")?.textContent).toContain(
      "8 stored sessions"
    );
    await vi.waitFor(() =>
      expect(
        host
          .querySelector("[data-flow-strike-heatmap]")
          ?.getAttribute("data-flow-strike-heatmap-state")
      ).toBe("response")
    );
    expect(
      host.querySelector("[data-flow-strike-heatmap-table]")
    ).not.toBeNull();
    expect(
      host.querySelector('[data-flow-strike-heatmap-spot="between"]')
    ).not.toBeNull();
    expect(
      host.querySelector('[data-flow-strike-heatmap-unread="true"]')
    ).not.toBeNull();
    expect(
      host.querySelector("[data-flow-strike-heatmap-inspector]")
    ).not.toBeNull();
    await vi.waitFor(() =>
      expect(
        host
          .querySelector("[data-flow-option-bubbles]")
          ?.getAttribute("data-flow-option-bubbles-state")
      ).toBe("response")
    );
    expect(
      host.querySelector("[data-flow-option-bubbles-chart]")
    ).not.toBeNull();
    expect(
      host.querySelectorAll("[data-flow-option-bubble]").length
    ).toBeGreaterThan(0);
    expect(
      host.querySelector("[data-flow-option-bubbles-table]")
    ).not.toBeNull();
    await vi.waitFor(() =>
      expect(
        host.querySelector("[data-flow-off-exchange-chart]")
      ).not.toBeNull()
    );
    expect(host.querySelector("[data-flow-off-exchange-table]")).not.toBeNull();
    expect(host.querySelector("[data-flow-off-exchange-finra]")).not.toBeNull();
  });

  it("renders the day-trading lab entry with all four intraday drivers", async () => {
    const entry = RESEARCH_LAB_ENTRIES.find(
      (item) => item.id === "day-trading"
    );
    expect(entry?.route).toBe("/day-trading");
    const host = await render("day-trading");
    await vi.waitFor(() =>
      expect(host.querySelectorAll("[data-pillar]")).toHaveLength(4)
    );
    expect(host.textContent).toContain("4/4 Live");
  });
});
