// @vitest-environment jsdom
import type {
  AgentOpsSummaryOutput,
  AgentTaskOutput,
  ResearchPaperOutput,
  SectorRotationSnapshot,
} from "@darkfactory/api";
import { act, type ReactElement } from "react";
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

import {
  type AgentOpsGateway,
  formatDuration,
  formatMetrics,
  labelledMetrics,
  type PapersGateway,
  parseMetricsText,
} from "./agent-ops-client.tsx";
import { AgentRunsWorkspace } from "./agent-runs-workspace.tsx";
import { MissionControl } from "./mission-control.tsx";
import { PapersWorkspace } from "./papers-workspace.tsx";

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
  for (const root of roots.splice(0)) await act(async () => root.unmount());
  return document.body.replaceChildren();
});

const flush = async () => ({
  ...(await (async () => {
    const results = {};
    for (let i = 0; i < 20; i += 1)
      Object.assign(results, await Promise.resolve());
    return results;
  })()),
});
const at = new Date("2026-01-02T03:04:05.000Z");

const task = (
  id: string,
  overrides: Partial<AgentTaskOutput> = {}
): AgentTaskOutput => ({
  agent: "omp",
  createdAt: at,
  finishedAt: null,
  id,
  kind: "backtest",
  links: [],
  metrics: {},
  paperId: null,
  startedAt: null,
  status: "queued",
  summary: null,
  title: `Task ${id}`,
  updatedAt: at,
  ...overrides,
});

const paper = (
  id: string,
  overrides: Partial<ResearchPaperOutput> = {}
): ResearchPaperOutput => ({
  authors: null,
  blockers: null,
  createdAt: at,
  id,
  identifier: null,
  kind: "paper",
  notes: null,
  reportedMetrics: {},
  reproducedMetrics: {},
  sourceUrl: null,
  stage: "queued",
  title: `Paper ${id}`,
  updatedAt: at,
  verdict: "pending",
  year: null,
  ...overrides,
});

const summary = (
  overrides: Partial<AgentOpsSummaryOutput> = {}
): AgentOpsSummaryOutput => ({
  failedLast24h: 1,
  latestEvents: [],
  paperStageCounts: {
    backtested: 0,
    forward_tested: 0,
    implemented: 0,
    ingested: 0,
    queued: 3,
    spec_extracted: 1,
    verdict: 0,
  },
  statusCounts: {
    blocked: 0,
    cancelled: 0,
    failed: 1,
    needs_review: 1,
    queued: 0,
    running: 1,
    succeeded: 1,
  },
  ...overrides,
});

const agentGateway = (
  tasks: AgentTaskOutput[],
  overrides: Partial<AgentOpsGateway> = {}
): AgentOpsGateway => ({
  appendEvent: vi.fn(async (input) => ({
    at,
    id: "e2",
    level: input.level ?? "info",
    message: input.message,
    taskId: input.taskId,
  })),
  createTask: vi.fn(async (input) =>
    task("new", { agent: input.agent, kind: input.kind, title: input.title })
  ),
  getTask: vi.fn(async (id: string) => ({
    events: [
      {
        at,
        id: "e1",
        level: "info" as const,
        message: "fold 3 done",
        taskId: id,
      },
    ],
    task: tasks.find((row) => row.id === id)!,
  })),
  listTasks: vi.fn(async () => tasks),
  summary: vi.fn(async () => summary()),
  updateTask: vi.fn(async (input) => ({
    ...tasks.find((row) => row.id === input.id)!,
    status: input.status ?? "queued",
  })),
  ...overrides,
});

const setValue = async (
  element:
    | HTMLInputElement
    | HTMLTextAreaElement
    | HTMLButtonElement
    | HTMLElement,
  value: string
) => {
  if (element.dataset["slot"] === "segmented-pills") {
    const btn = element.querySelector<HTMLButtonElement>(
      `button[data-value="${value}"]`
    );
    if (btn === null) throw new Error(`Missing pill ${value}`);
    return await act(async () => {
      btn.click();
      return await flush();
    });
  }
  if (element.getAttribute("role") === "combobox") {
    await act(async () => {
      (element as HTMLButtonElement).click();
      return await flush();
    });
    const option = document.querySelector<HTMLButtonElement>(
      `[role="option"][data-option-value="${value}"]`
    );
    return await act(async () => {
      option?.click();
      return await flush();
    });
  }
  if (element.getAttribute("role") === "radiogroup") {
    const radio = element.querySelector<HTMLButtonElement>(
      `[role="radio"][data-value="${value}"]`
    );
    return await act(async () => {
      radio?.click();
      return await flush();
    });
  }
  const prototype =
    element instanceof HTMLTextAreaElement
      ? HTMLTextAreaElement.prototype
      : element instanceof HTMLSelectElement
        ? HTMLSelectElement.prototype
        : HTMLInputElement.prototype;
  return await act(async () => {
    Object.getOwnPropertyDescriptor(prototype, "value")!.set!.call(
      element,
      value
    );
    element.dispatchEvent(
      new Event(element instanceof HTMLSelectElement ? "change" : "input", {
        bubbles: true,
      })
    );
    return await flush();
  });
};

const clickButton = async (label: string) => {
  const button = [...document.querySelectorAll("button")].find((node) => {
    return (
      node.getAttribute("aria-label") === label ||
      node.textContent?.trim() === label
    );
  });
  if (button === undefined) throw new Error(`Missing button ${label}`);
  return await act(async () => {
    button.click();
    return await flush();
  });
};

const byLabel = <T extends Element>(label: string): T => {
  const found = document.querySelector<T>(`[aria-label="${label}"]`);
  if (found === null) throw new Error(`Missing ${label}`);
  return found;
};

const mount = async (element: ReactElement) => {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  roots.push(root);
  await act(async () => {
    root.render(element);
    return await flush();
  });
  return container;
};

const pendingSectorRotation = () => new Promise<never>(() => undefined);

describe("mission control", () => {
  it("shows counters and splits tasks into needs-you, running and recent results", async () => {
    const gateway = agentGateway(
      [
        task("a", { status: "needs_review" }),
        task("b", { startedAt: at, status: "running" }),
        task("c", {
          metrics: { sharpe: 0.7 },
          status: "succeeded",
          summary: "Walk-forward passed",
        }),
        task("d", { status: "failed" }),
      ],
      {
        summary: vi.fn(async () =>
          summary({
            latestEvents: [
              {
                at: new Date("2026-10-23T12:00:00Z"),
                id: "ev-1",
                level: "info",
                message: "Backtest completed",
                taskId: "c",
                taskKind: "backtest",
                taskTitle: "Task c",
              },
            ],
          })
        ),
      }
    );
    const container = await mount(
      <MissionControl
        gateway={gateway}
        sectorRotation={pendingSectorRotation}
      />
    );
    expect(
      container.querySelector('[data-counter="Failed 24 h"]')?.textContent
    ).toBe("1");
    expect(container.querySelector('[data-stage="queued"]')?.textContent).toBe(
      "3"
    );
    // Stage counts wrap as a grid; task tables scroll in focusable regions, not the page.
    expect(
      container.querySelector('[data-stage="queued"]')?.closest("dl")
    ).not.toBeNull();
    const scrollers = [...container.querySelectorAll("[data-table-scroll]")];
    expect(scrollers).toHaveLength(4);
    expect(
      scrollers.every((node) => node.getAttribute("tabindex") === "0")
    ).toBe(true);
    const section = (id: string) =>
      [
        ...container.querySelectorAll(
          `section[aria-labelledby="${id}"] tbody tr`
        ),
      ].map((row) => row.getAttribute("data-task-id"));
    expect(section("mc-attention")).toEqual(["a", "d"]);
    expect(section("mc-running")).toEqual(["b"]);
    expect(section("mc-recent")).toEqual(["c"]);
    expect(container.textContent).toContain("Sharpe=0.7");
    // The task kind prints as words, not as its code.
    expect(
      [
        ...(container
          .querySelector('tr[data-task-id="a"]')
          ?.querySelectorAll("td") ?? []),
      ].map((cell) => cell.textContent)
    ).toContain("Backtest");
    const tabButtons = [
      ...container.querySelectorAll("[data-slot='segmented-pills'] button"),
    ] as HTMLButtonElement[];
    await act(async () => tabButtons[1]?.click());
    expect(
      (container.querySelector("[data-mc-tab='recent']") as HTMLElement).hidden
    ).toBe(false);
    await act(async () => tabButtons[2]?.click());
    expect(
      (container.querySelector("[data-mc-tab='events']") as HTMLElement).hidden
    ).toBe(false);
    await act(async () => tabButtons[0]?.click());
    expect(
      (container.querySelector("[data-mc-tab='running']") as HTMLElement).hidden
    ).toBe(false);
    await act(async () =>
      (
        container.querySelector(
          'button[aria-label="Reload mission control"]'
        ) as HTMLButtonElement
      ).click()
    );
    expect(gateway.summary).toHaveBeenCalledTimes(2);
    return expect(container.textContent).toContain("Backtest completed");
  });

  it("shows one-line empty states when there is no activity", async () => {
    const container = await mount(
      <MissionControl
        gateway={agentGateway([])}
        sectorRotation={pendingSectorRotation}
      />
    );
    expect(container.textContent).toContain("Nothing needs you.");
    expect(container.textContent).toContain("No task is running.");
    return expect(container.textContent).toContain("No finished tasks yet.");
  });

  it("names the cause and the time of a failed session summary, with a reload link", async () => {
    const timedOut = await mount(
      <MissionControl
        gateway={agentGateway([])}
        sectorRotation={pendingSectorRotation}
        summaryState={{
          failure: {
            at: "2026-10-09T14:05:00.000Z",
            code: null,
            kind: "timeout",
          },
          type: "error",
        }}
      />
    );
    const note = timedOut.querySelector("[data-summary-failure]");
    expect(note?.getAttribute("data-summary-failure")).toBe("timeout");
    expect(note?.getAttribute("role")).toBe("note");
    expect(note?.textContent).toBe(
      "Workspace session summary not loaded: the request timed out at 14:05 UTC. Agent data below loads separately. Reload"
    );
    expect(
      note?.querySelector("[data-summary-reload]")?.getAttribute("href")
    ).toBe("/dashboard");
    // The agent data below still loads.
    expect(timedOut.textContent).toContain("Nothing needs you.");

    // The page's own deadline stopped the request: the note names its length.
    const deadline = await mount(
      <MissionControl
        gateway={agentGateway([])}
        sectorRotation={pendingSectorRotation}
        summaryState={{
          failure: {
            at: "2026-10-09T14:05:00.000Z",
            code: null,
            kind: "timeout",
            timeoutMs: 10_000,
          },
          type: "error",
        }}
      />
    );
    expect(
      deadline.querySelector("[data-summary-failure]")?.textContent
    ).toContain("the request timed out after 10 s at 14:05 UTC.");

    const failed = await mount(
      <MissionControl
        gateway={agentGateway([])}
        sectorRotation={pendingSectorRotation}
        summaryState={{
          failure: {
            at: "2026-10-09T14:05:00.000Z",
            code: "STORAGE_ERROR 503",
            kind: "request-failed",
          },
          type: "error",
        }}
      />
    );
    expect(
      failed.querySelector("[data-summary-failure=request-failed]")?.textContent
    ).toBe(
      "Workspace session summary not loaded: the request failed at 14:05 UTC (STORAGE_ERROR 503). Agent data below loads separately. Reload"
    );

    // A state built before `failure` existed still names a failed request.
    const legacy = await mount(
      <MissionControl
        gateway={agentGateway([])}
        sectorRotation={pendingSectorRotation}
        summaryState={{ type: "error" }}
      />
    );
    expect(
      legacy.querySelector("[data-summary-failure=request-failed]")?.textContent
    ).toBe(
      "Workspace session summary not loaded: the request failed. Agent data below loads separately. Reload"
    );

    const invalidTime = await mount(
      <MissionControl
        gateway={agentGateway([])}
        sectorRotation={pendingSectorRotation}
        summaryState={{
          failure: {
            at: "not-a-date",
            code: null,
            kind: "cancelled",
          },
          type: "error",
        }}
      />
    );
    expect(invalidTime.textContent).toContain("the request was cancelled.");

    const ready = await mount(
      <MissionControl
        gateway={agentGateway([])}
        sectorRotation={pendingSectorRotation}
        summaryState={{ type: "ready" }}
      />
    );
    expect(ready.querySelector("[data-summary-failure]")).toBeNull();
    return expect(ready.textContent).not.toContain("Workspace session summary");
  });

  it("loads the sector rotation card from the supplied loader", async () => {
    const snapshot: SectorRotationSnapshot = {
      asOf: "2026-10-30",
      benchmark: "SPY",
      changes: [],
      previousDate: "2026-10-29",
      recentTransitions: [],
      schemaVersion: 1,
      sectors: [],
      timeframe: "daily",
    };
    const load = vi.fn(async () => snapshot);
    const container = await mount(
      <MissionControl gateway={agentGateway([])} sectorRotation={load} />
    );
    expect(load).toHaveBeenCalledTimes(1);
    return expect(container.textContent).toContain(
      "No quadrant changes since 2026-10-29."
    );
  });

  return it("reports storage failures with the cause the server names", async () => {
    const notConfigured =
      "Agent operations storage is not configured on this server; nothing was saved. Set the database connection, then retry.";
    const gateway = agentGateway([], {
      summary: vi.fn(async () => {
        throw Object.assign(new Error(notConfigured), {
          code: "STORAGE_ERROR",
        });
      }),
    });
    const container = await mount(
      <MissionControl
        gateway={gateway}
        sectorRotation={pendingSectorRotation}
      />
    );
    expect(container.querySelector('[role="alert"]')?.textContent).toContain(
      `Storage error (503): ${notConfigured}`
    );
    await clickButton("Retry");
    return expect(gateway.summary).toHaveBeenCalledTimes(2);
  });
});

describe("agent runs workspace", () => {
  it("creates a task, filters, expands events and changes status with an audit event", async () => {
    const tasks = [
      task("a", {
        kind: "forward_test",
        metrics: {
          folds: 5,
          mode: "research_only",
          period: "2026-01-02",
          wf_cagr: 0.12,
        },
      }),
    ];
    const gateway = agentGateway(tasks);
    const container = await mount(
      <AgentRunsWorkspace gateway={gateway} initialTaskId={null} />
    );
    expect(container.querySelectorAll("tbody tr[data-task-id]")).toHaveLength(
      1
    );
    // A kind, a metric key and a code value print as words; a number and a date print as written.
    const row = container.querySelector('tr[data-task-id="a"]');
    const cells = [...(row?.querySelectorAll("td") ?? [])].map(
      (cell) => cell.textContent
    );
    expect(cells[1]).toBe("Forward test");
    expect(cells[5]).toBe(
      "Folds=5 · Mode=Research only · Period=2026-01-02 · Walk-forward CAGR=0.12"
    );
    expect(row?.textContent).not.toMatch(/[a-z]_[a-z]/);
    expect(container.querySelector("select")).toBeNull();
    expect(
      [...byLabel("Filter by kind").querySelectorAll('[role="radio"]')].map(
        (option) => option.textContent
      )
    ).toContain("Forward test");

    await clickButton("New task");
    await act(async () => {
      byLabel<HTMLButtonElement>("New task kind").click();
      return await flush();
    });
    expect(
      [...document.querySelectorAll('[role="option"]')].map(
        (option) => option.textContent
      )
    ).toContain("Forward test");
    await act(async () => {
      byLabel<HTMLButtonElement>("New task kind").click();
      return await flush();
    });

    await setValue(
      byLabel<HTMLInputElement>("New task title"),
      "Fit jump model"
    );
    await clickButton("Create task");
    expect(gateway.createTask).toHaveBeenCalledWith({
      agent: "operator",
      kind: "research",
      title: "Fit jump model",
    });
    expect(container.textContent).toContain("Created Fit jump model");
    await clickButton("Close drawer");

    await setValue(byLabel("Filter by status"), "running");
    expect(gateway.listTasks).toHaveBeenLastCalledWith({
      limit: 200,
      status: "running",
    });
    await setValue(byLabel("Filter by kind"), "backtest");
    expect(gateway.listTasks).toHaveBeenLastCalledWith({
      kind: "backtest",
      limit: 200,
      status: "running",
    });
    await clickButton("Reload tasks");
    await clickButton("New task");
    await setValue(byLabel<HTMLButtonElement>("New task kind"), "ops");
    await setValue(byLabel<HTMLInputElement>("New task agent"), "rig");
    await setValue(byLabel<HTMLInputElement>("New task summary"), "Check");
    await clickButton("Create task");
    expect(document.querySelector('[role="dialog"]')?.textContent).toContain(
      "Title and agent are required."
    );
    await clickButton("Close drawer");

    await clickButton("Expand Task a");
    expect(gateway.getTask).toHaveBeenCalledWith("a");
    expect(container.textContent).toContain("fold 3 done");
    // The expanded metrics list prints the same words.
    const metricsList = container.querySelector(
      '[aria-label="Task metrics"] dl'
    );
    expect(
      [...(metricsList?.querySelectorAll("dt") ?? [])].map(
        (term) => term.textContent
      )
    ).toEqual(["Folds", "Mode", "Period", "Walk-forward CAGR"]);
    expect(
      [...(metricsList?.querySelectorAll("dd") ?? [])].map(
        (value) => value.textContent
      )
    ).toEqual(["5", "Research only", "2026-01-02", "0.12"]);

    await setValue(byLabel<HTMLSelectElement>("Task a status"), "needs_review");
    expect(gateway.updateTask).toHaveBeenCalledWith({
      id: "a",
      status: "needs_review",
    });
    expect(gateway.appendEvent).toHaveBeenCalledWith({
      level: "info",
      message: "Operator set status queued -> needs_review",
      taskId: "a",
    });
    await setValue(byLabel<HTMLInputElement>("Event for Task a"), "Looks good");
    await clickButton("Add event");
    expect(gateway.appendEvent).toHaveBeenLastCalledWith({
      level: "info",
      message: "Looks good",
      taskId: "a",
    });
  });

  it("shows empty, forbidden and error states with retry", async () => {
    const empty = await mount(
      <AgentRunsWorkspace gateway={agentGateway([])} initialTaskId={null} />
    );
    expect(empty.textContent).toContain("No tasks match.");
    for (const root of roots.splice(0)) await act(async () => root.unmount());
    document.body.replaceChildren();

    const forbidden = await mount(
      <AgentRunsWorkspace
        gateway={agentGateway([], {
          listTasks: vi.fn(async () =>
            Promise.reject({ code: "FORBIDDEN", message: "Operator only" })
          ),
        })}
        initialTaskId={null}
      />
    );
    expect(forbidden.querySelector("[data-operator-access]")).not.toBeNull();
    for (const root of roots.splice(0)) await act(async () => root.unmount());
    document.body.replaceChildren();

    const listTasks = vi
      .fn()
      .mockRejectedValueOnce(new Error("boom"))
      .mockResolvedValueOnce([]);
    const errored = await mount(
      <AgentRunsWorkspace
        gateway={agentGateway([], { listTasks })}
        initialTaskId={null}
      />
    );
    expect(errored.querySelector('[role="alert"]')).not.toBeNull();
    await clickButton("Retry");
    expect(listTasks).toHaveBeenCalledTimes(2);
  });

  it("labels metric keys, keeps names as stored and keeps two keys that share a label", async () => {
    const metrics = {
      framework: "vibe_trading",
      mode: "research_only",
      sharpe: 1,
      Sharpe: 2,
    };
    expect(
      formatDuration(
        {
          finishedAt: new Date(at.getTime() + (78 * 24 + 13) * 3_600_000),
          startedAt: at,
        },
        at
      )
    ).toBe("78d 13h");
    expect(
      formatDuration(
        {
          finishedAt: new Date(at.getTime() + 5 * 3_600_000 + 18 * 60_000),
          startedAt: at,
        },
        at
      )
    ).toBe("5h 18m");
    expect(labelledMetrics(metrics)).toEqual([
      ["Framework", "vibe_trading"],
      ["Mode", "Research only"],
      ["Sharpe", 1],
      ["Sharpe", 2],
    ]);
    expect(formatMetrics(metrics)).toBe(
      "Framework=vibe_trading · Mode=Research only · Sharpe=1 · Sharpe=2"
    );
    const container = await mount(
      <AgentRunsWorkspace
        gateway={agentGateway([task("a", { metrics })])}
        initialTaskId={null}
      />
    );
    await clickButton("Expand Task a");
    const list = container.querySelector('[aria-label="Task metrics"] dl');
    expect(
      [...(list?.querySelectorAll("dt") ?? [])].map((term) => term.textContent)
    ).toEqual(["Framework", "Mode", "Sharpe", "Sharpe"]);
    expect(
      [...(list?.querySelectorAll("dd") ?? [])].map(
        (value) => value.textContent
      )
    ).toEqual(["vibe_trading", "Research only", "1", "2"]);
  });

  it("keeps the tasks table inside a positioned scroll box", async () => {
    const container = await mount(
      <AgentRunsWorkspace
        gateway={agentGateway([task("a")])}
        initialTaskId={null}
      />
    );
    const scroll = container.querySelector("[data-agent-tasks-scroll]");
    // The sr-only "Expand" header label is absolutely positioned; the box must contain it.
    expect(scroll?.querySelector("table th .sr-only")?.textContent).toBe(
      "Expand"
    );
    return expect(scroll?.className.split(" ")).toEqual(
      expect.arrayContaining(["relative", "overflow-x-auto"])
    );
  });

  return it("opens the task named by initialTaskId", async () => {
    const gateway = agentGateway([task("a")]);
    await mount(<AgentRunsWorkspace gateway={gateway} initialTaskId="a" />);
    return expect(gateway.getTask).toHaveBeenCalledWith("a");
  });
});

describe("papers workspace", () => {
  it("adds a paper with title and URL, then edits stage, verdict, blockers and metrics inline", async () => {
    let rows = [paper("p1", { blockers: "gamma unknown", kind: "article" })];
    const gateway: PapersGateway = {
      add: vi.fn(async (input) => {
        const created = paper("p2", {
          sourceUrl: input.sourceUrl ?? null,
          title: input.title,
        });
        rows = [...rows, created];
        return created;
      }),
      addFromArxiv: vi.fn(),
      list: vi.fn(async () => rows),
      update: vi.fn(async (input) => {
        const next = {
          ...rows.find((row) => row.id === input.id)!,
          blockers: input.blockers ?? null,
          reproducedMetrics: input.reproducedMetrics ?? {},
          stage: input.stage!,
          verdict: input.verdict!,
        };
        rows = rows.map((row) => (row.id === next.id ? next : row));
        return next;
      }),
    };
    const container = await mount(<PapersWorkspace gateway={gateway} />);
    expect(container.textContent).toContain("gamma unknown");
    expect(container.textContent).toContain("Article");

    await clickButton("Add paper");
    await clickButton("Add paper manually");
    await setValue(byLabel<HTMLInputElement>("Paper title"), "SSRN paper");
    await setValue(
      [...document.querySelectorAll("label")]
        .find((label) => /^Source URL/u.test(label.textContent ?? ""))
        ?.querySelector("input") as HTMLInputElement,
      "https://domain.test/ssrn"
    );
    await clickButton("Save paper");
    expect(gateway.add).toHaveBeenCalledWith({
      sourceUrl: "https://domain.test/ssrn",
      title: "SSRN paper",
    });
    expect(container.querySelectorAll("tbody tr[data-paper-id]")).toHaveLength(
      2
    );

    await clickButton("Edit Paper p1");
    await setValue(byLabel<HTMLSelectElement>("Paper p1 stage"), "implemented");
    await setValue(byLabel<HTMLSelectElement>("Paper p1 verdict"), "promising");
    await setValue(byLabel<HTMLTextAreaElement>("Paper p1 blockers"), "");
    await setValue(
      byLabel<HTMLTextAreaElement>("Paper p1 reproduced metrics"),
      "sharpe=0.5\nsample=2004-2025"
    );
    await clickButton("Save");
    expect(gateway.update).toHaveBeenCalledWith({
      blockers: null,
      id: "p1",
      notes: null,
      reportedMetrics: {},
      reproducedMetrics: { sample: "2004-2025", sharpe: 0.5 },
      stage: "implemented",
      verdict: "promising",
    });
    return expect(
      container.querySelector('[data-paper-id="p1"] [data-stage]')?.textContent
    ).toBe("Implemented");
  });

  return it("rejects a blank title without calling the API", async () => {
    const gateway: PapersGateway = {
      add: vi.fn(),
      addFromArxiv: vi.fn(),
      list: vi.fn(async () => []),
      update: vi.fn(),
    };
    const container = await mount(<PapersWorkspace gateway={gateway} />);
    await clickButton("Add paper");
    await clickButton("Add paper manually");
    await clickButton("Save paper");
    expect(gateway.add).not.toHaveBeenCalled();
    return expect(container.textContent).toContain("Title is required.");
  });
});

describe("metrics text parsing", () =>
  it("parses key=value lines into numbers and strings and reports bad lines", () => {
    expect(parseMetricsText("a=1\nb = x; c=-2.5")).toEqual({
      a: 1,
      b: "x",
      c: -2.5,
    });
    return expect(parseMetricsText("novalue")).toBe("Bad metric line: novalue");
  }));
