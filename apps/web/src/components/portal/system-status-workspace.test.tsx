// @vitest-environment jsdom
import type { SystemStatusOverviewOutput } from "@darkfactory/api";
import { act, type ReactElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";

import {
  createBrowserSystemStatusGateway,
  type SystemStatusGateway,
  SystemStatusWorkspace,
} from "./system-status-workspace.tsx";

const NOW = new Date("2026-11-29T03:00:00.000Z");
const NOW_ISO = NOW.toISOString();
const DEADLINE_TEXT = "The status request did not answer within 20 seconds";

type Overall = SystemStatusOverviewOutput["overall"]["state"];

const HEADLINES: Readonly<Record<Overall, string>> = {
  degraded: "1 service degraded: Demo execution stack",
  operational: "All 3 probed services operational; 1 not probed",
  outage: "1 service in outage: Demo execution stack",
};

// One example of every service state and every record state that has its own print rule.
const makeOverview = (
  state: Overall = "degraded",
  checkedAt: string = NOW_ISO
): SystemStatusOverviewOutput => ({
  checkedAt,
  entities: [
    {
      active: 2,
      attention: 1,
      breakdown: [
        { count: 2, label: "Running", tone: "info" },
        { count: 1, label: "Needs review", tone: "warning" },
      ],
      capped: false,
      failed: 0,
      group: "operations",
      href: "/agents",
      id: "agent-tasks",
      name: "Agent tasks",
      state: "attention",
      summary:
        "2 active, 1 needing review or blocked, 0 failed in the last 24 hours",
      total: 3,
      updatedAt: NOW_ISO,
    },
    {
      active: 1,
      attention: 0,
      breakdown: [
        { count: 1, label: "Running", tone: "info" },
        { count: 99, label: "Succeeded", tone: "success" },
      ],
      capped: true,
      failed: 0,
      group: "strategies",
      href: "/backtests",
      id: "backtest-runs",
      name: "Backtest runs",
      state: "healthy",
      summary:
        "100 runs read (1 active, 99 succeeded, 0 failed in the last 24 hours); latest 100 rows counted; older rows are not counted",
      total: 100,
      updatedAt: NOW_ISO,
    },
    {
      active: null,
      attention: null,
      breakdown: [],
      capped: false,
      failed: null,
      group: "research",
      href: "/research",
      id: "research-papers",
      name: "Research papers",
      state: "unread",
      summary: "Not read: Agent operations summary read failed",
      total: null,
      updatedAt: null,
    },
    {
      active: 0,
      attention: 0,
      breakdown: [],
      capped: false,
      failed: 0,
      group: "portfolio",
      href: "/drafts",
      id: "golive-drafts",
      name: "Go-live order drafts",
      state: "idle",
      summary: "No go-live order drafts for the current order session day",
      total: 0,
      updatedAt: null,
    },
  ],
  overall: {
    counts: {
      degraded: state === "degraded" ? 1 : 0,
      idle: 1,
      notProbed: 1,
      operational: state === "operational" ? 3 : 2,
      outage: state === "outage" ? 1 : 0,
      total: 6,
      unconfigured: 1,
    },
    entityTotals: {
      active: 3,
      attention: 1,
      cappedTypes: 1,
      failed: 0,
      totalRecords: 103,
      trackedTypes: 4,
      unreadTypes: 1,
    },
    headline: HEADLINES[state],
    state,
  },
  services: [
    {
      group: "control_plane",
      href: null,
      id: "postgres-storage",
      metrics: [{ label: "Answered reads", value: "9/9" }],
      name: "PostgreSQL & governed stores",
      nextStep: "No action needed",
      reason: "9 of 9 governed record reads answered",
      // The store reports no time for its state.
      since: null,
      state: "operational",
      subItems: [],
    },
    {
      group: "execution_infra",
      href: "/deployments",
      id: "quantvps-stack",
      metrics: [
        { label: "Running", value: "1/2" },
        { label: "Snapshot time", value: "2026-11-29 03:00 UTC" },
      ],
      name: "Demo execution stack",
      nextStep: "Inspect the stopped service on /deployments",
      reason: "1 service stopped",
      // The snapshot time is a metric: it is not the start of the state.
      since: null,
      state: state === "operational" ? "operational" : state,
      subItems: [
        {
          detail: "Stopped (exited, exit status not reported)",
          id: "deploy-exec-node",
          name: "exec-node",
          since: NOW_ISO,
          state: "outage",
        },
        {
          detail: "Running (healthy)",
          id: "deploy-vertex-web",
          name: "vertex-web",
          since: null,
          state: "operational",
        },
      ],
    },
    {
      group: "market_feeds",
      href: "/portfolio",
      id: "feed-ibkr-monitor",
      metrics: [{ label: "Gateway", value: "live" }],
      name: "IBKR read-only monitor",
      nextStep: "No action needed",
      reason: "The IBKR gateway is live",
      // The gateway reports the start of its state.
      since: NOW_ISO,
      state: "operational",
      subItems: [],
    },
    {
      group: "market_feeds",
      href: "/portfolio",
      id: "feed-ibkr-portfolio",
      metrics: [],
      name: "IBKR portfolio snapshot endpoint",
      nextStep: "Open /portfolio to read a live answer",
      reason: "Endpoint is configured; this page has no check for it",
      since: null,
      state: "not_probed",
      subItems: [],
    },
    {
      group: "engines_timers",
      href: "/engines",
      id: "rig-engines",
      metrics: [],
      name: "Rig trading engine timers",
      nextStep: "No action needed",
      reason: "The rig answered and reports no units",
      since: null,
      state: "idle",
      subItems: [],
    },
    {
      group: "capabilities",
      href: null,
      id: "capability-email",
      metrics: [],
      name: "Email delivery",
      nextStep: "Switch the capability on when it is needed",
      reason: "Switched off in capabilities.yaml",
      since: null,
      state: "unconfigured",
      subItems: [],
    },
  ],
});

type Deferred = Readonly<{
  reject: (reason: unknown) => void;
  resolve: (value: SystemStatusOverviewOutput) => void;
  signal: AbortSignal;
}>;

/** A gateway whose requests answer only when the test says so. */
const manualGateway = () => {
  const requests: Deferred[] = [];
  // The web lib target predates Promise.withResolvers, so the executor form stays.
  const overview = vi.fn<SystemStatusGateway["overview"]>(
    (signal) =>
      new Promise<SystemStatusOverviewOutput>((resolve, reject) => {
        requests.push({ reject, resolve, signal });
      })
  );
  const request = (index: number): Deferred => {
    const found = requests[index];
    if (found === undefined) throw new Error(`No request ${index}`);
    return found;
  };
  return { gateway: { overview }, overview, request };
};

const testGlobal: typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean } =
  globalThis;
const roots: Root[] = [];

beforeAll(() => {
  testGlobal.IS_REACT_ACT_ENVIRONMENT = true;
});

afterEach(async () => {
  vi.useRealTimers();
  vi.restoreAllMocks();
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

const advance = async (milliseconds: number) => {
  await act(async () => {
    vi.advanceTimersByTime(milliseconds);
  });
  await flush();
};

const answer = async (deferred: Deferred, state: Overall) => {
  await act(async () => deferred.resolve(makeOverview(state)));
  await flush();
};

/** The button whose whole text is `text` (a counter is part of the text: "All(10)"). */
const button = (container: HTMLElement, text: string): HTMLButtonElement => {
  const found = [...container.querySelectorAll("button")].find(
    (candidate) => candidate.textContent === text
  );
  if (found === undefined) throw new Error(`Button not found: ${text}`);
  return found;
};

const click = async (container: HTMLElement, text: string) => {
  await act(async () => button(container, text).click());
};

const row = (container: HTMLElement, id: string): HTMLElement => {
  const found = container.querySelector<HTMLElement>(
    `[data-service-id="${id}"], [data-entity-id="${id}"]`
  );
  if (found === null) throw new Error(`Row not found: ${id}`);
  return found;
};

const readyWorkspace = async (
  state: Overall = "degraded",
  refreshMs = 0
): Promise<HTMLElement> => {
  const container = await render(
    <SystemStatusWorkspace
      gateway={{ overview: () => Promise.resolve(makeOverview(state)) }}
      now={() => NOW}
      refreshMs={refreshMs}
    />
  );
  await flush();
  return container;
};

const setVisibility = (state: "hidden" | "visible") => {
  Object.defineProperty(document, "visibilityState", {
    configurable: true,
    get: () => state,
  });
  document.dispatchEvent(new Event("visibilitychange"));
};

describe("SystemStatusWorkspace", () => {
  afterEach(() => {
    Reflect.deleteProperty(document, "visibilityState");
  });

  it("shows a loading status, then the headline and the overall badge in a polite live region", async () => {
    const { gateway, request } = manualGateway();
    const container = await render(
      <SystemStatusWorkspace gateway={gateway} now={() => NOW} refreshMs={0} />
    );
    const loading = container.querySelector('[role="status"]');
    expect(loading?.getAttribute("aria-busy")).toBe("true");
    expect(loading?.textContent).toBe(
      "Loading the status of Vertex services and records"
    );

    await answer(request(0), "operational");
    const live = container.querySelector('[aria-live="polite"]');
    expect(live?.getAttribute("aria-atomic")).toBe("true");
    expect(live?.getAttribute("data-status-overall")).toBe("operational");
    expect(live?.textContent).toBe(
      "All 3 probed services operational; 1 not probedStatus:Probed services operational"
    );
    expect(live?.closest("h2")).not.toBeNull();
    // No timer: the description names no auto-refresh and the page has no pause control.
    expect(container.textContent).toContain(
      "Checked 03:00 UTC: 6 services and 4 record types."
    );
    expect(container.textContent).not.toContain("Auto-refresh");
  });

  it.each([
    ["degraded", "Degraded"],
    ["outage", "Service outage"],
  ] as const)("labels the overall state %s as %s", async (state, label) => {
    const container = await readyWorkspace(state);
    const live = container.querySelector('[aria-live="polite"]');
    expect(live?.getAttribute("data-status-overall")).toBe(state);
    expect(live?.textContent).toBe(`${HEADLINES[state]}Status:${label}`);
  });

  it("prints every service state with its own label and a link only for a row with a page", async () => {
    const container = await readyWorkspace("degraded");
    const badgeOf = (id: string) =>
      row(container, id).querySelector('[data-slot="badge"]')?.textContent;
    expect(badgeOf("postgres-storage")).toBe("Status:Operational");
    expect(badgeOf("quantvps-stack")).toBe("Status:Degraded");
    expect(badgeOf("feed-ibkr-portfolio")).toBe("Status:Not probed");
    expect(badgeOf("rig-engines")).toBe("Status:Idle");
    expect(badgeOf("capability-email")).toBe("Status:Not configured");
    expect(
      row(container, "quantvps-stack").getAttribute("data-service-state")
    ).toBe("degraded");

    // href null: no link at all, not a link to nowhere.
    expect(row(container, "postgres-storage").querySelector("a")).toBeNull();
    expect(row(container, "capability-email").querySelector("a")).toBeNull();
    const link = row(container, "quantvps-stack").querySelector("a");
    expect(link?.getAttribute("href")).toBe("/deployments");
    expect(link?.getAttribute("aria-label")).toBe("Open Demo execution stack");
    expect(link?.textContent).toBe("Open");

    // Every metric of a row is printed as "label:value", whatever its label.
    expect(row(container, "postgres-storage").textContent).toContain(
      "Answered reads:9/9"
    );
    expect(row(container, "quantvps-stack").textContent).toContain(
      "Running:1/2Snapshot time:2026-11-29 03:00 UTC"
    );
    // "Since" is printed only for a time that the source reports for the state.
    expect(row(container, "feed-ibkr-monitor").textContent).toContain(
      "Gateway:liveSince 03:00 UTC"
    );
    for (const id of ["postgres-storage", "quantvps-stack", "rig-engines"]) {
      expect(row(container, id).textContent).toContain(
        "Source reports no time for this state"
      );
      expect(row(container, id).textContent).not.toContain("Since");
    }
  });

  it("opens the sub-items with one stable label and names the list only while it is in the page", async () => {
    const container = await readyWorkspace("outage");
    const stack = row(container, "quantvps-stack");
    const details = button(stack, "Details (2)");
    expect(details.getAttribute("aria-expanded")).toBe("false");
    expect(details.hasAttribute("aria-controls")).toBe(false);
    expect(stack.querySelector("ul")).toBeNull();
    // A row without sub-items has no such button.
    expect(
      row(container, "postgres-storage").querySelector("button")
    ).toBeNull();

    await click(stack, "Details (2)");
    expect(details.getAttribute("aria-expanded")).toBe("true");
    const listId = details.getAttribute("aria-controls");
    expect(listId).toBe("service-subitems-quantvps-stack");
    const list = container.ownerDocument.getElementById(listId ?? "");
    expect(list?.getAttribute("aria-label")).toBe(
      "Demo execution stack sub-items"
    );
    expect(list?.textContent).toContain(
      "exec-nodeStatus:OutageStopped (exited, exit status not reported)Since 03:00 UTC"
    );
    expect(list?.textContent).toContain(
      "vertex-webStatus:OperationalRunning (healthy)No state start reported"
    );

    await click(stack, "Details (2)");
    expect(details.getAttribute("aria-expanded")).toBe("false");
    expect(details.hasAttribute("aria-controls")).toBe(false);
    expect(stack.querySelector("ul")).toBeNull();
  });

  it("prints Not read for a count that no query returned and marks a capped count", async () => {
    const container = await readyWorkspace("degraded");
    const totalOf = (id: string) =>
      row(container, id).querySelector("[data-entity-total]")?.textContent;

    const papers = row(container, "research-papers");
    expect(totalOf("research-papers")).toBe("Not read");
    expect(papers.querySelector('[data-slot="badge"]')?.textContent).toBe(
      "Status:Not read"
    );
    expect(papers.getAttribute("data-entity-state")).toBe("unread");
    expect(papers.textContent).toContain(
      "Not read: Agent operations summary read failed"
    );
    expect(papers.textContent).toContain("No record time read");
    // No digit at all in a card whose counts were not read.
    expect(papers.textContent).not.toMatch(/\d/u);

    const runs = row(container, "backtest-runs");
    expect(totalOf("backtest-runs")).toBe("100+");
    // One neutral line: the summary above it names the rows that were counted.
    const cappedNote = [...runs.querySelectorAll("p")].find(
      (line) =>
        line.textContent ===
        "Row limit reached; the summary says which rows were counted"
    );
    expect(cappedNote?.className).toBe("text-muted-foreground text-xs");
    expect(runs.textContent).toContain(
      "latest 100 rows counted; older rows are not counted"
    );
    expect(runs.textContent).toContain("Status:99 Succeeded");
    // Records were read and none needs review: the badge claims no activity and is not green.
    const runsBadge = runs.querySelector('[data-slot="badge"]');
    expect(runsBadge?.textContent).toBe("Status:Read");
    expect(runsBadge?.getAttribute("data-status")).toBe("neutral");

    const tasks = row(container, "agent-tasks");
    expect(totalOf("agent-tasks")).toBe("3");
    expect(tasks.textContent).not.toContain("Row limit reached");
    expect(tasks.textContent).toContain("Updated 03:00 UTC");
    const inspect = tasks.querySelector("a");
    expect(inspect?.getAttribute("href")).toBe("/agents");
    expect(inspect?.getAttribute("aria-label")).toBe("Inspect Agent tasks");

    // A count of zero that was read stays a zero.
    expect(totalOf("golive-drafts")).toBe("0");
  });

  it("writes the summary cards with a lower-bound mark and the record types that the sums cover", async () => {
    const container = await readyWorkspace("degraded");
    const cards = [...container.querySelectorAll("dl")].map(
      (card) => card.textContent
    );
    expect(cards).toEqual([
      "Operational services2/61 not probed, 1 idle, 1 not configured",
      "Service problems10 outage, 1 degraded",
      "Records103+3+ active in 3 of 4 record types; 1 type not read; 1 type at the row limit",
      "Records needing review1+1 needing review, 0 failed in the last 24 hours in 3 of 4 record types; 1 type not read; 1 type at the row limit",
    ]);
  });

  it("filters by state bucket, section and query, and the counters follow the section and the query", async () => {
    const container = await readyWorkspace("degraded");
    const rows = () => ({
      entities: container.querySelectorAll("[data-entity-id]").length,
      services: container.querySelectorAll("[data-service-id]").length,
    });
    expect(rows()).toEqual({ entities: 4, services: 6 });
    expect(button(container, "All(10)").getAttribute("aria-pressed")).toBe(
      "true"
    );

    // The degraded service, the record type needing review and the one that was not read.
    await click(container, "Needs attention(3)");
    expect(rows()).toEqual({ entities: 2, services: 1 });
    expect(
      button(container, "Needs attention(3)").getAttribute("aria-pressed")
    ).toBe("true");

    await click(container, "Not probed or off(4)");
    expect(rows()).toEqual({ entities: 1, services: 3 });
    expect(row(container, "feed-ibkr-portfolio")).not.toBeNull();

    await click(container, "Operational or read(3)");
    expect(rows()).toEqual({ entities: 1, services: 2 });

    await click(container, "Services");
    expect(rows()).toEqual({ entities: 0, services: 2 });
    expect(button(container, "All(6)")).not.toBeNull();
    await click(container, "Records");
    expect(rows()).toEqual({ entities: 1, services: 0 });
    expect(button(container, "Needs attention(2)")).not.toBeNull();
    await click(container, "All");
    await click(container, "All(10)");

    const input = container.querySelector<HTMLInputElement>(
      'input[aria-label="Filter services and records"]'
    );
    const type = async (next: string) => {
      await act(async () => {
        Object.getOwnPropertyDescriptor(
          HTMLInputElement.prototype,
          "value"
        )?.set?.call(input, next);
        input?.dispatchEvent(new Event("input", { bubbles: true }));
      });
    };
    expect(
      container.querySelector('button[aria-label="Clear filter query"]')
    ).toBeNull();

    await type("exec-node");
    expect(rows()).toEqual({ entities: 0, services: 1 });
    expect(button(container, "All(1)")).not.toBeNull();
    expect(button(container, "Operational or read(0)")).not.toBeNull();

    await type("no-such-vertex-service");
    expect(rows()).toEqual({ entities: 0, services: 0 });
    expect(container.textContent).toContain("No matching status items");
    await act(async () =>
      container
        .querySelector<HTMLButtonElement>(
          'button[aria-label="Clear filter query"]'
        )
        ?.click()
    );
    expect(input?.value).toBe("");
    expect(rows()).toEqual({ entities: 4, services: 6 });

    await type("no-such-vertex-service");
    await click(container, "Services");
    await click(container, "Reset filters");
    expect(rows()).toEqual({ entities: 4, services: 6 });
    expect(container.textContent).not.toContain("No matching status items");
  });

  it("keeps Refresh enabled with one label and a click replaces the pending request: the older answer arrives last and the newer data stays", async () => {
    const { gateway, overview, request } = manualGateway();
    const container = await render(
      <SystemStatusWorkspace gateway={gateway} now={() => NOW} refreshMs={0} />
    );
    await answer(request(0), "operational");
    const refresh = button(container, "Refresh");
    expect(refresh.getAttribute("aria-busy")).toBe("false");

    await click(container, "Refresh");
    expect(overview).toHaveBeenCalledTimes(2);
    expect(button(container, "Refresh")).toBe(refresh);
    expect(refresh.getAttribute("aria-busy")).toBe("true");
    expect(refresh.disabled).toBe(false);
    expect(request(1).signal.aborted).toBe(false);

    // Second click while request 1 is pending: request 2 replaces it.
    await click(container, "Refresh");
    expect(overview).toHaveBeenCalledTimes(3);
    expect(request(1).signal.aborted).toBe(true);
    expect(request(2).signal.aborted).toBe(false);

    await answer(request(2), "outage");
    expect(container.textContent).toContain(HEADLINES.outage);
    expect(refresh.getAttribute("aria-busy")).toBe("false");

    // The older request answers last, with another state: the page keeps the newer answer.
    await answer(request(1), "degraded");
    expect(container.textContent).toContain(HEADLINES.outage);
    expect(container.textContent).not.toContain(HEADLINES.degraded);
    // A late failure of the replaced request changes nothing either.
    await act(async () => request(1).reject(new Error("late failure")));
    await flush();
    expect(container.querySelector("[data-status-warning]")).toBeNull();
  });

  it("stops waiting for a first request after 20 seconds and says what may be down", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(NOW);
    const { gateway, request } = manualGateway();
    const container = await render(
      <SystemStatusWorkspace gateway={gateway} refreshMs={0} />
    );
    await advance(19_999);
    expect(container.querySelector('[role="status"]')).not.toBeNull();
    expect(request(0).signal.aborted).toBe(false);

    await advance(1);
    const alert = container.querySelector('[role="alert"]');
    expect(alert?.getAttribute("data-status-load")).toBe("error");
    expect(alert?.textContent).toContain("Load failed 03:00 UTC");
    expect(alert?.textContent).toContain(DEADLINE_TEXT);
    expect(alert?.textContent).toContain(
      "This page reads the control-plane database through the web app, so a failed first load can mean that the database or the web app itself is down."
    );
    expect(request(0).signal.aborted).toBe(true);

    // The answer that arrives after the deadline is ignored.
    await answer(request(0), "operational");
    expect(
      container.querySelector('[data-status-load="error"]')
    ).not.toBeNull();
    expect(container.textContent).not.toContain(HEADLINES.operational);
  });

  it("retries a failed first load with a button that stays enabled", async () => {
    const { gateway, request } = manualGateway();
    const container = await render(
      <SystemStatusWorkspace gateway={gateway} now={() => NOW} refreshMs={0} />
    );
    await act(async () => request(0).reject(new Error("upstream timed out")));
    await flush();
    expect(container.querySelector('[role="alert"]')?.textContent).toContain(
      "upstream timed out"
    );
    const retry = button(container, "Retry");
    expect(retry.getAttribute("aria-busy")).toBe("false");

    await click(container, "Retry");
    expect(retry.getAttribute("aria-busy")).toBe("true");
    expect(retry.disabled).toBe(false);
    await answer(request(1), "operational");
    expect(container.textContent).toContain(HEADLINES.operational);
    expect(container.querySelector('[role="alert"]')).toBeNull();
  });

  it("turns a gateway that throws before it returns a promise into a load failure", async () => {
    const container = await render(
      <SystemStatusWorkspace
        gateway={{
          overview: () => {
            throw new Error("client could not be created");
          },
        }}
        now={() => NOW}
        refreshMs={0}
      />
    );
    await flush();
    expect(container.querySelector('[role="alert"]')?.textContent).toContain(
      "client could not be created"
    );
  });

  it("warns that the status is old while a refresh is pending, on a clock that a timer advances", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(NOW);
    const { gateway, overview, request } = manualGateway();
    const container = await render(
      <SystemStatusWorkspace gateway={gateway} refreshMs={5000} />
    );
    await answer(request(0), "operational");
    expect(container.textContent).toContain("Auto-refresh every 5 s.");

    // 5 s: the timer starts request 1, which never answers. 10 s: exactly two intervals old.
    await advance(10_000);
    expect(overview).toHaveBeenCalledTimes(2);
    expect(container.querySelector("[data-status-warning]")).toBeNull();
    expect(container.textContent).toContain(HEADLINES.operational);

    // 15 s: nothing rendered the page in between; the clock tick alone shows the warning.
    await advance(5000);
    expect(overview).toHaveBeenCalledTimes(2);
    expect(button(container, "Refresh").getAttribute("aria-busy")).toBe("true");
    const stale = container.querySelector('[data-status-warning="stale"]');
    expect(stale?.getAttribute("role")).toBe("status");
    expect(stale?.textContent).toBe(
      "Status below is from 03:00 UTC; newer status is not loaded."
    );

    // 25 s: the deadline of request 1. The warning now names the failure too.
    await advance(10_000);
    const failed = container.querySelector(
      '[data-status-warning="refresh-failed"]'
    );
    expect(failed?.getAttribute("role")).toBe("alert");
    expect(failed?.textContent).toBe(
      `Refresh failed: ${DEADLINE_TEXT}. Status below is from 03:00 UTC; newer status is not loaded.`
    );
    expect(request(1).signal.aborted).toBe(true);
    // The late answer of the timed-out request does not replace the shown status.
    await answer(request(1), "outage");
    expect(container.textContent).toContain(HEADLINES.operational);

    // The next tick asks again; its answer clears the warning.
    await advance(5000);
    expect(overview).toHaveBeenCalledTimes(3);
    await answer(request(2), "degraded");
    expect(container.querySelector("[data-status-warning]")).toBeNull();
    expect(container.textContent).toContain(HEADLINES.degraded);
  });

  it("keeps the last status and names its time when a refresh fails", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(NOW);
    const { gateway, overview, request } = manualGateway();
    const container = await render(
      <SystemStatusWorkspace gateway={gateway} refreshMs={5000} />
    );
    await answer(request(0), "operational");

    await advance(5000);
    await act(async () => request(1).reject(new Error("temporary poll error")));
    await flush();
    expect(overview).toHaveBeenCalledTimes(2);
    const warning = container.querySelector('[role="alert"]');
    expect(warning?.textContent).toBe(
      "Refresh failed: temporary poll error. Status below is from 03:00 UTC; newer status is not loaded."
    );
    expect(container.textContent).toContain(HEADLINES.operational);
    expect(container.querySelectorAll("[data-service-id]")).toHaveLength(6);
  });

  it("pauses the timer with one stable label, and the paused status becomes stale", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(NOW);
    const { gateway, overview, request } = manualGateway();
    const container = await render(
      <SystemStatusWorkspace gateway={gateway} refreshMs={5000} />
    );
    await answer(request(0), "operational");
    const toggle = button(container, "Auto-refresh");
    expect(toggle.getAttribute("aria-pressed")).toBe("true");

    await click(container, "Auto-refresh");
    expect(button(container, "Auto-refresh")).toBe(toggle);
    expect(toggle.getAttribute("aria-pressed")).toBe("false");
    expect(container.textContent).toContain("Auto-refresh paused.");
    expect(container.textContent).not.toContain("Auto-refresh every");

    await advance(15_000);
    expect(overview).toHaveBeenCalledTimes(1);
    expect(
      container.querySelector('[data-status-warning="stale"]')?.textContent
    ).toBe("Status below is from 03:00 UTC; newer status is not loaded.");

    await click(container, "Auto-refresh");
    expect(toggle.getAttribute("aria-pressed")).toBe("true");
    await advance(5000);
    expect(overview).toHaveBeenCalledTimes(2);
  });

  it("starts no second request from the timer while one is pending", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(NOW);
    const { gateway, overview } = manualGateway();
    await render(<SystemStatusWorkspace gateway={gateway} refreshMs={5000} />);
    await advance(15_000);
    expect(overview).toHaveBeenCalledTimes(1);
  });

  it("stops the timer and shows the sign-in step when the session ended", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(NOW);
    const { gateway, overview, request } = manualGateway();
    const container = await render(
      <SystemStatusWorkspace gateway={gateway} refreshMs={5000} />
    );
    await answer(request(0), "operational");
    expect(container.querySelectorAll("[data-service-id]")).toHaveLength(6);

    await advance(5000);
    await act(async () =>
      request(1).reject({
        code: "UNAUTHORIZED",
        message: "Authentication required",
      })
    );
    await flush();
    const panel = container.querySelector('[data-status-load="unauthorized"]');
    expect(panel?.getAttribute("role")).toBe("alert");
    expect(panel?.textContent).toContain("Session ended");
    expect(panel?.textContent).toContain(
      "Status refresh is stopped and no status is shown."
    );
    const signIn = panel?.querySelector("a");
    expect(signIn?.getAttribute("href")).toBe("/sign-in?callbackURL=%2Fstatus");
    expect(signIn?.textContent).toBe("Sign in again");
    // The old status is gone and nothing asks again.
    expect(container.querySelectorAll("[data-service-id]")).toHaveLength(0);
    expect(container.querySelector('[aria-live="polite"]')).toBeNull();
    await advance(60_000);
    setVisibility("visible");
    expect(overview).toHaveBeenCalledTimes(2);
  });

  it("stops the timer and shows the operator access panel on 403", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(NOW);
    const overview = vi
      .fn<SystemStatusGateway["overview"]>()
      .mockRejectedValue({ code: "FORBIDDEN" });
    const container = await render(
      <SystemStatusWorkspace gateway={{ overview }} refreshMs={5000} />
    );
    await flush();
    const panel = container.querySelector('[data-operator-access="required"]');
    expect(panel?.getAttribute("data-operator-feature")).toBe("system-status");
    expect(container.querySelectorAll("[data-service-id]")).toHaveLength(0);
    await advance(60_000);
    expect(overview).toHaveBeenCalledTimes(1);
  });

  it("reads the clock at once on return to the tab, so old status shows its warning without a wait for the tick", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(NOW);
    const { gateway, request } = manualGateway();
    const container = await render(
      <SystemStatusWorkspace gateway={gateway} refreshMs={5000} />
    );
    await answer(request(0), "operational");

    // 10.001 s: one millisecond past two intervals, and the last clock tick was at 10 s.
    setVisibility("hidden");
    await advance(10_001);
    expect(container.querySelector("[data-status-warning]")).toBeNull();
    // A change to hidden reads no clock.
    await act(async () => setVisibility("hidden"));
    expect(container.querySelector("[data-status-warning]")).toBeNull();

    await act(async () => setVisibility("visible"));
    expect(
      container.querySelector('[data-status-warning="stale"]')?.textContent
    ).toBe("Status below is from 03:00 UTC; newer status is not loaded.");
  });

  it("runs the clock timer only while a state that prints a time is shown", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(NOW);
    const renderWith = async (overview: SystemStatusGateway["overview"]) => {
      const container = await render(
        <SystemStatusWorkspace gateway={{ overview }} refreshMs={0} />
      );
      await flush();
      return container;
    };

    // Loading: the request deadline is the only timer.
    const pending = manualGateway();
    await renderWith(pending.overview);
    expect(vi.getTimerCount()).toBe(1);
    // Ready: the deadline is cleared and the clock runs.
    await answer(pending.request(0), "operational");
    expect(vi.getTimerCount()).toBe(1);
    await act(async () => roots.pop()?.unmount());
    expect(vi.getTimerCount()).toBe(0);

    // Operator access panel and sign-in step: fixed texts, no timer at all.
    for (const code of ["FORBIDDEN", "UNAUTHORIZED"]) {
      const container = await renderWith(() => Promise.reject({ code }));
      expect(
        container.querySelector(
          '[data-operator-access="required"], [data-status-load="unauthorized"]'
        )
      ).not.toBeNull();
      expect(vi.getTimerCount()).toBe(0);
      await act(async () => roots.pop()?.unmount());
    }

    // Load failure: the title prints the failure time, so the clock runs.
    const failed = await renderWith(() =>
      Promise.reject(new Error("no route"))
    );
    expect(failed.querySelector('[data-status-load="error"]')).not.toBeNull();
    expect(vi.getTimerCount()).toBe(1);
  });

  it("skips ticks in a hidden tab and asks at once on return when the last answer is one interval old", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(NOW);
    const { gateway, overview, request } = manualGateway();
    await render(<SystemStatusWorkspace gateway={gateway} refreshMs={5000} />);
    await answer(request(0), "operational");

    setVisibility("hidden");
    await advance(4999);
    // Back before one interval passed: the last answer is new enough.
    setVisibility("visible");
    expect(overview).toHaveBeenCalledTimes(1);

    setVisibility("hidden");
    await advance(10_000);
    expect(overview).toHaveBeenCalledTimes(1);
    await act(async () => setVisibility("visible"));
    expect(overview).toHaveBeenCalledTimes(2);
    // A second event while that request is pending starts no other one.
    await act(async () => setVisibility("visible"));
    expect(overview).toHaveBeenCalledTimes(2);
  });

  it("aborts the pending request on unmount and ignores its answer", async () => {
    const { gateway, request } = manualGateway();
    const container = await render(
      <SystemStatusWorkspace gateway={gateway} now={() => NOW} refreshMs={0} />
    );
    await act(async () => roots.pop()?.unmount());
    expect(request(0).signal.aborted).toBe(true);
    const errors = vi.spyOn(console, "error");
    await answer(request(0), "outage");
    expect(container.innerHTML).toBe("");
    expect(errors).not.toHaveBeenCalled();
  });

  it("prints the date of a status that is not from the current UTC day", async () => {
    const container = await render(
      <SystemStatusWorkspace
        gateway={{
          overview: () =>
            Promise.resolve(
              makeOverview("operational", "2026-11-28T23:58:00.000Z")
            ),
        }}
        now={() => NOW}
        refreshMs={0}
      />
    );
    await flush();
    expect(container.textContent).toContain("Checked 2026-11-28 23:58 UTC:");
  });

  it("sends the abort signal with the browser request and builds the client once", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(() =>
      Promise.resolve(
        new Response(JSON.stringify({ json: makeOverview("operational") }), {
          headers: { "content-type": "application/json" },
          status: 200,
        })
      )
    );
    const browserGateway = createBrowserSystemStatusGateway();
    const controller = new AbortController();
    const first = await browserGateway.overview(controller.signal);
    expect(first.overall.state).toBe("operational");
    const second = await browserGateway.overview(controller.signal);
    expect(second.services).toHaveLength(6);
    expect(fetchSpy).toHaveBeenCalledTimes(2);

    controller.abort();
    const requestOf = (call: readonly unknown[]): Request | undefined =>
      call.find((argument): argument is Request => argument instanceof Request);
    const sent = requestOf(fetchSpy.mock.calls[0] ?? []);
    expect(sent?.url).toBe(
      "http://localhost:3000/api/orpc/systemStatus/overview"
    );
    expect(sent?.signal.aborted).toBe(true);
  });
});
