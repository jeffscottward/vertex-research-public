// @vitest-environment jsdom
import type {
  AgentAlertEventOutput,
  AgentAlertRuleOutput,
  AgentMemoryEntryOutput,
  AgentRolloutExperimentOutput,
  AgentSteeringDirectiveOutput,
  ApiClient,
} from "@darkfactory/api";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";

import {
  type AgentProductionGateway,
  createAgentProductionGateway,
  createBrowserAgentProductionGateway,
  describeAgentProductionFailure,
  formatBps,
  formatPercent,
  isAgentProductionForbidden,
} from "./agent-production-client.ts";
import { AgentProductionSection } from "./agent-production-section.tsx";

const testGlobal: typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean } =
  globalThis;
beforeAll(() => {
  testGlobal.IS_REACT_ACT_ENVIRONMENT = true;
});

const roots: Root[] = [];
afterEach(async () => {
  for (const root of roots.splice(0)) await act(async () => root.unmount());
  document.body.replaceChildren();
});

const flush = async () => {
  for (let i = 0; i < 10; i += 1) await Promise.resolve();
};

const NOW = new Date("2026-12-15T18:00:00.000Z");

const SAMPLE_ROLLOUT: AgentRolloutExperimentOutput = {
  createdAt: NOW,
  experimentKey: "prompt-v2",
  id: "exp-1",
  name: "Prompt v2 canary",
  notes: null,
  optInOverrides: {},
  status: "draft",
  targetFramework: "tradingagents",
  updatedAt: NOW,
  variants: [
    { name: "control", weightBps: 8000 },
    { name: "candidate", weightBps: 2000 },
  ],
};

const SAMPLE_RULE: AgentAlertRuleOutput = {
  comparator: "gte",
  cooldownMinutes: 60,
  createdAt: NOW,
  enabled: true,
  id: "rule-1",
  lastEvaluatedAt: null,
  lastTriggeredAt: null,
  metric: "error_rate",
  minSamples: 5,
  name: "High error rate",
  notifyPhone: true,
  purpose: "live",
  targetFramework: "tradingagents",
  threshold: 0.2,
  updatedAt: NOW,
  windowMinutes: 60,
};

const SAMPLE_EVENT: AgentAlertEventOutput = {
  acknowledgedAt: null,
  deliveryStatus: "sent",
  firedAt: NOW,
  firedWindowBucket: 100,
  id: "ev-1",
  metric: "error_rate",
  observedValue: 0.4,
  ruleId: "rule-1",
  ruleName: "High error rate",
  sampleCount: 10,
  summary: "error_rate=0.4 breached gte 0.2",
  targetFramework: "tradingagents",
  threshold: 0.2,
  windowMinutes: 60,
};

const SAMPLE_MEMORY: AgentMemoryEntryOutput = {
  confidence: 0.9,
  createdAt: NOW,
  createdBy: "op-1",
  entryKey: "vix-term",
  expiresAt: null,
  id: "mem-1",
  namespace: "research-findings",
  scopeKey: "SPY",
  sourceRunId: null,
  status: "active",
  summary: "Backwardation raises realized vol",
  tags: ["vol"],
  updatedAt: NOW,
};

const SAMPLE_DIRECTIVE: AgentSteeringDirectiveOutput = {
  acknowledgedAt: null,
  acknowledgedBy: null,
  childRunId: "run-p1-sub-a",
  createdAt: NOW,
  expiresAt: null,
  id: "dir-1",
  instruction: "Check 30d skew",
  issuedBy: "op-1",
  kind: "focus",
  parentRunId: "run-p1",
  seq: 1,
  status: "pending",
};

const makeGateway = (
  overrides: Partial<AgentProductionGateway> = {}
): AgentProductionGateway => ({
  acknowledgeEvent: vi.fn(async () => ({
    event: { ...SAMPLE_EVENT, acknowledgedAt: NOW },
  })),
  acknowledgeSteering: vi.fn(async () => ({
    directive: { ...SAMPLE_DIRECTIVE, status: "acknowledged" as const },
  })),
  archiveMemory: vi.fn(async () => ({
    entry: { ...SAMPLE_MEMORY, status: "archived" as const },
  })),
  compareRollout: vi.fn(async () => ({
    arms: [
      {
        deltaSuccessRateVsBaseline: 0,
        failedRuns: 1,
        meanCostUsd: 0.1,
        p95LatencyMs: 1200,
        succeededRuns: 4,
        successRate: 0.8,
        totalRuns: 5,
        variant: "control",
        weightBps: 8000,
      },
      {
        deltaSuccessRateVsBaseline: null,
        failedRuns: 0,
        meanCostUsd: null,
        p95LatencyMs: null,
        succeededRuns: 0,
        successRate: null,
        totalRuns: 0,
        variant: "candidate",
        weightBps: 2000,
      },
    ],
    experiment: SAMPLE_ROLLOUT,
  })),
  createRollout: vi.fn(async () => ({ experiment: SAMPLE_ROLLOUT })),
  createRule: vi.fn(async () => ({ rule: SAMPLE_RULE })),
  deleteMemory: vi.fn(async () => ({ deleted: true })),
  deleteRollout: vi.fn(async () => ({ deleted: true })),
  deleteRule: vi.fn(async () => ({ deleted: true })),
  evaluateNow: vi.fn(async () => ({
    evaluatedAt: NOW,
    evaluatedRules: 1,
    skippedRules: [],
    triggeredEvents: [SAMPLE_EVENT],
  })),
  listEvents: vi.fn(async () => ({
    events: [
      SAMPLE_EVENT,
      { ...SAMPLE_EVENT, acknowledgedAt: NOW, id: "ev-2" },
    ],
  })),
  listMemory: vi.fn(async () => ({
    entries: [SAMPLE_MEMORY, { ...SAMPLE_MEMORY, id: "mem-2", tags: [] }],
  })),
  listRollouts: vi.fn(async () => ({
    experiments: [
      SAMPLE_ROLLOUT,
      { ...SAMPLE_ROLLOUT, id: "exp-2", status: "active" as const },
    ],
  })),
  listRules: vi.fn(async () => ({ rules: [SAMPLE_RULE] })),
  listSteering: vi.fn(async () => ({
    directives: [
      SAMPLE_DIRECTIVE,
      {
        ...SAMPLE_DIRECTIVE,
        id: "dir-2",
        seq: 2,
        status: "acknowledged" as const,
      },
    ],
  })),
  previewAssignment: vi.fn(async () => ({
    assignment: {
      bucket: 1200,
      experimentKey: "prompt-v2",
      experimentStatus: "draft" as const,
      matchedOverride: true,
      subjectId: "run-subject-1",
      variant: { name: "control", weightBps: 8000 },
    },
  })),
  sendSteering: vi.fn(async () => ({ directive: SAMPLE_DIRECTIVE })),
  supersedeSteering: vi.fn(async () => ({
    directive: { ...SAMPLE_DIRECTIVE, status: "superseded" as const },
  })),
  updateRollout: vi.fn(async () => ({
    experiment: { ...SAMPLE_ROLLOUT, status: "active" as const },
  })),
  updateRule: vi.fn(async () => ({ rule: { ...SAMPLE_RULE, enabled: false } })),
  upsertMemory: vi.fn(async () => ({ entry: SAMPLE_MEMORY })),
  ...overrides,
});

const mount = async (element: React.ReactElement) => {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  roots.push(root);
  await act(async () => {
    root.render(element);
    await flush();
  });
  return container;
};

const deferred = <T,>() => {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, reject, resolve };
};

const setInputValue = async (
  input: HTMLInputElement | HTMLSelectElement,
  value: string
) => {
  const proto =
    input instanceof HTMLSelectElement
      ? HTMLSelectElement.prototype
      : HTMLInputElement.prototype;
  const setter = Object.getOwnPropertyDescriptor(proto, "value")?.set;
  await act(async () => {
    setter?.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
    input.dispatchEvent(new Event("change", { bubbles: true }));
  });
};

describe("agent-production-client & AgentProductionSection", () => {
  it("formats percentages/bps, classifies forbidden/failure errors, and wires the browser gateway", async () => {
    expect(formatPercent(null)).toBe("Not recorded");
    expect(formatPercent(0.825)).toBe("82.5%");
    expect(formatBps(8000)).toBe("80.00% (8000 bps)");
    expect(isAgentProductionForbidden(null)).toBe(false);
    expect(isAgentProductionForbidden({ code: "FORBIDDEN" })).toBe(true);
    expect(isAgentProductionForbidden({ status: 403 })).toBe(true);
    expect(describeAgentProductionFailure({ message: "Custom error" })).toBe(
      "Custom error"
    );
    expect(
      describeAgentProductionFailure({ code: "STORAGE_ERROR" })
    ).toBeTruthy();
    expect(describeAgentProductionFailure("plain-error")).toBeTruthy();
    // Default factory path (returns frozen lazy gateway without issuing any fetch)
    const defaultBrowserGw = createBrowserAgentProductionGateway();
    expect(Object.isFrozen(defaultBrowserGw)).toBe(true);

    const fakeClient = {
      agentProduction: {
        alerts: {
          acknowledgeEvent: vi.fn(async () => ({ event: SAMPLE_EVENT })),
          createRule: vi.fn(async () => ({ rule: SAMPLE_RULE })),
          deleteRule: vi.fn(async () => ({ deleted: true })),
          evaluateNow: vi.fn(async () => ({
            evaluatedAt: NOW,
            evaluatedRules: 0,
            skippedRules: [],
            triggeredEvents: [],
          })),
          listEvents: vi.fn(async () => ({ events: [] })),
          listRules: vi.fn(async () => ({ rules: [] })),
          updateRule: vi.fn(async () => ({ rule: SAMPLE_RULE })),
        },
        memory: {
          archive: vi.fn(async () => ({ entry: SAMPLE_MEMORY })),
          delete: vi.fn(async () => ({ deleted: true })),
          list: vi.fn(async () => ({ entries: [] })),
          upsert: vi.fn(async () => ({ entry: SAMPLE_MEMORY })),
        },
        rollouts: {
          compare: vi.fn(async () => ({
            arms: [],
            experiment: SAMPLE_ROLLOUT,
          })),
          create: vi.fn(async () => ({ experiment: SAMPLE_ROLLOUT })),
          delete: vi.fn(async () => ({ deleted: true })),
          list: vi.fn(async () => ({ experiments: [] })),
          previewAssignment: vi.fn(async () => ({ assignment: {} })),
          update: vi.fn(async () => ({ experiment: SAMPLE_ROLLOUT })),
        },
        steering: {
          acknowledge: vi.fn(async () => ({ directive: SAMPLE_DIRECTIVE })),
          list: vi.fn(async () => ({ directives: [] })),
          send: vi.fn(async () => ({ directive: SAMPLE_DIRECTIVE })),
          supersede: vi.fn(async () => ({ directive: SAMPLE_DIRECTIVE })),
        },
      },
    } as unknown as ApiClient;

    const gw = createBrowserAgentProductionGateway(() => fakeClient);
    await gw.listRules();
    await gw.createRule({
      cooldownMinutes: 60,
      metric: "error_rate",
      minSamples: 5,
      name: "r",
      notifyPhone: true,
      targetFramework: null,
      threshold: 0.2,
      windowMinutes: 60,
    });
    await gw.updateRule({ enabled: false, id: "r1" });
    await gw.deleteRule("r1");
    await gw.listEvents();
    await gw.acknowledgeEvent("e1");
    await gw.evaluateNow();
    await gw.listRollouts();
    await gw.createRollout({
      experimentKey: "k",
      name: "n",
      optInOverrides: {},
      status: "draft",
      targetFramework: "tradingagents",
      variants: [{ name: "control", weightBps: 10_000 }],
    });
    await gw.updateRollout({ id: "e1", status: "active" });
    await gw.deleteRollout("e1");
    await gw.previewAssignment("e1", "sub-1");
    await gw.compareRollout("e1");
    await gw.listSteering("p1");
    await gw.listSteering();
    await gw.sendSteering({
      childRunId: "c1",
      instruction: "hi",
      kind: "focus",
      parentRunId: "p1",
    });
    await gw.acknowledgeSteering("d1");
    await gw.supersedeSteering("d1");
    await gw.listMemory({ namespace: "ns", query: "q" });
    await gw.listMemory();
    await gw.upsertMemory({
      confidence: 1,
      entryKey: "ek",
      namespace: "ns",
      scopeKey: "sc",
      summary: "s",
      tags: [],
    });
    await gw.archiveMemory("m1");
    await gw.deleteMemory("m1");
    expect(createAgentProductionGateway(fakeClient)).toBeDefined();
  });

  it("renders forbidden and error+retry states cleanly", async () => {
    const forbiddenGw = makeGateway({
      listRollouts: vi.fn(async () => {
        throw { code: "FORBIDDEN" };
      }),
    });
    const forbiddenEl = await mount(
      <AgentProductionSection gateway={forbiddenGw} />
    );
    expect(forbiddenEl.textContent).toContain("Operator access required");

    let failOnce = true;
    const errorGw = makeGateway({
      listRollouts: vi.fn(async () => {
        if (failOnce) {
          failOnce = false;
          throw new Error("DB unreachable");
        }
        return { experiments: [] };
      }),
    });
    const errEl = await mount(<AgentProductionSection gateway={errorGw} />);
    expect(errEl.textContent).toContain("DB unreachable");
    const retryBtn = [...errEl.querySelectorAll("button")].find(
      (b) => b.textContent === "Retry"
    );
    await act(async () => {
      retryBtn?.click();
      await flush();
    });
    expect(errEl.textContent).toContain(
      "No A/B rollout experiments configured yet."
    );

    // Unmount during pending loads across all 4 tabs and action failures/forbidden
    let resolvePending: ((value: unknown) => void) | undefined;
    const pendingGw = makeGateway({
      listEvents: vi.fn(async () => ({ events: [] })),
      listMemory: vi.fn(() => {
        const d = deferred<{ entries: AgentMemoryEntryOutput[] }>();
        resolvePending = d.resolve as (value: unknown) => void;
        return d.promise;
      }),
      listRollouts: vi.fn(() => {
        const d = deferred<{ experiments: AgentRolloutExperimentOutput[] }>();
        resolvePending = d.resolve as (value: unknown) => void;
        return d.promise;
      }),
      listRules: vi.fn(() => {
        const d = deferred<{ rules: AgentAlertRuleOutput[] }>();
        resolvePending = d.resolve as (value: unknown) => void;
        return d.promise;
      }),
      listSteering: vi.fn(() => {
        const d = deferred<{ directives: AgentSteeringDirectiveOutput[] }>();
        resolvePending = d.resolve as (value: unknown) => void;
        return d.promise;
      }),
    });
    for (const t of ["rollouts", "alerts", "memory", "steering"] as const) {
      const box = document.createElement("div");
      document.body.appendChild(box);
      const r = createRoot(box);
      await act(async () => {
        r.render(<AgentProductionSection gateway={pendingGw} initialTab={t} />);
      });
      await act(async () => {
        r.unmount();
      });
      await act(async () => {
        resolvePending?.({
          directives: [],
          entries: [],
          experiments: [],
          rules: [],
        });
        await flush();
      });
    }

    // Unmount during rejected load AND during rejected action
    const lateReject = deferred<{
      experiments: AgentRolloutExperimentOutput[];
    }>();
    const lateAction = deferred<never>();
    const lateGw = makeGateway({
      evaluateNow: vi.fn(() => lateAction.promise),
      listRollouts: vi.fn(() => lateReject.promise),
    });
    const lateBox = document.createElement("div");
    document.body.appendChild(lateBox);
    const lateRoot = createRoot(lateBox);
    await act(async () => {
      lateRoot.render(<AgentProductionSection gateway={lateGw} />);
    });
    await act(async () => {
      lateRoot.unmount();
    });
    await act(async () => {
      lateReject.reject(new Error("late-load-error"));
      await flush();
    });

    const actBox = document.createElement("div");
    document.body.appendChild(actBox);
    const actRoot = createRoot(actBox);
    await act(async () => {
      actRoot.render(
        <AgentProductionSection gateway={lateGw} initialTab="alerts" />
      );
      await flush();
    });
    const evalBtnLate = [...actBox.querySelectorAll("button")].find((b) =>
      b.textContent?.includes("Evaluate now")
    );
    await act(async () => {
      evalBtnLate?.click();
    });
    await act(async () => {
      actRoot.unmount();
    });
    await act(async () => {
      lateAction.reject(new Error("late-action-error"));
      await flush();
    });

    // Default gateway prop instantiation (unmounts immediately before any network effect settles)
    const defaultBox = document.createElement("div");
    document.body.appendChild(defaultBox);
    const defaultRoot = createRoot(defaultBox);
    await act(async () => {
      defaultRoot.render(<AgentProductionSection />);
    });
    await act(async () => {
      defaultRoot.unmount();
    });
  });

  it("exercises Rollouts, Alerts, Memory, and Steering tabs end to end", async () => {
    const gw = makeGateway();
    const el = await mount(<AgentProductionSection gateway={gw} />);

    // Rollouts: invalid weight sum submit guard, edit all fields, create, preview (override + non-override), compare, activate/pause, delete
    const inputs = el.querySelectorAll("input");
    await setInputValue(inputs[0] as HTMLInputElement, "new-exp");
    await setInputValue(inputs[1] as HTMLInputElement, "New Exp");
    await setInputValue(inputs[2] as HTMLInputElement, "vibe_trading");
    await setInputValue(inputs[3] as HTMLInputElement, "");
    await setInputValue(inputs[4] as HTMLInputElement, "");
    await act(async () => {
      el.querySelector("form")?.dispatchEvent(
        new Event("submit", { bubbles: true, cancelable: true })
      );
      await flush();
    });
    expect(gw.createRollout).not.toHaveBeenCalled();

    await setInputValue(inputs[3] as HTMLInputElement, "7000");
    await setInputValue(inputs[4] as HTMLInputElement, "3000");
    await setInputValue(inputs[5] as HTMLInputElement, "subject-custom");
    await act(async () => {
      el.querySelector("form")?.dispatchEvent(
        new Event("submit", { bubbles: true, cancelable: true })
      );
      await flush();
    });
    expect(gw.createRollout).toHaveBeenCalled();

    const btn = (label: string) =>
      [...el.querySelectorAll("button")].find((b) =>
        b.textContent?.includes(label)
      );
    await act(async () => {
      btn("Preview")?.click();
      await flush();
    });
    expect(el.textContent).toContain("bucket 1200, override");
    vi.mocked(gw.previewAssignment).mockResolvedValueOnce({
      assignment: {
        bucket: 4500,
        experimentKey: "prompt-v2",
        experimentStatus: "draft",
        matchedOverride: false,
        subjectId: "subject-custom",
        variant: { name: "control", weightBps: 8000 },
      },
    });
    await act(async () => {
      btn("Preview")?.click();
      await flush();
    });
    expect(el.textContent).toContain("bucket 4500)");
    await act(async () => {
      btn("Compare")?.click();
      await flush();
    });
    expect(el.textContent).toContain("Variant outcomes");
    await act(async () => {
      btn("Activate")?.click();
      await flush();
    });
    await act(async () => {
      btn("Pause")?.click();
      await flush();
    });
    await act(async () => {
      el.querySelector<HTMLButtonElement>(
        'button[aria-label^="Delete rollout"]'
      )?.click();
      await flush();
    });
    expect(gw.deleteRollout).toHaveBeenCalled();

    // Switch to Alerts tab (include disabled + global rule so all labels render)
    vi.mocked(gw.listRules).mockResolvedValue({
      rules: [
        SAMPLE_RULE,
        {
          ...SAMPLE_RULE,
          enabled: false,
          id: "rule-2",
          name: "Global disabled",
          targetFramework: null,
        },
      ],
    });
    await act(async () => {
      btn("Production Alerts")?.click();
      await flush();
    });
    const alertInputs = el.querySelectorAll("input");
    await setInputValue(alertInputs[0] as HTMLInputElement, "Latency spike");
    await setInputValue(alertInputs[1] as HTMLInputElement, "");
    await setInputValue(alertInputs[2] as HTMLInputElement, "5000");
    expect(el.querySelector("select")).toBeNull();
    const metricCombo = el.querySelector<HTMLButtonElement>(
      '[role="combobox"][aria-label="Metric"]'
    );
    await act(async () => {
      metricCombo?.click();
      await flush();
    });
    await act(async () => {
      el.querySelector<HTMLButtonElement>(
        '[role="option"][data-option-value="p95_latency_ms"]'
      )?.click();
      await flush();
    });
    await act(async () => {
      el.querySelector("form")?.dispatchEvent(
        new Event("submit", { bubbles: true, cancelable: true })
      );
      await flush();
    });
    await setInputValue(alertInputs[0] as HTMLInputElement, "Scoped rule");
    await setInputValue(alertInputs[1] as HTMLInputElement, "tradingagents");
    await act(async () => {
      el.querySelector("form")?.dispatchEvent(
        new Event("submit", { bubbles: true, cancelable: true })
      );
      await flush();
    });
    expect(gw.createRule).toHaveBeenCalledTimes(2);
    await act(async () => {
      btn("Evaluate now")?.click();
      await flush();
    });
    expect(el.textContent).toContain("Evaluated 1 rules");
    await act(async () => {
      btn("Disable")?.click();
      await flush();
    });
    await act(async () => {
      btn("Acknowledge")?.click();
      await flush();
    });
    await act(async () => {
      el.querySelector<HTMLButtonElement>(
        'button[aria-label^="Delete alert rule"]'
      )?.click();
      await flush();
    });

    // Switch to Memory tab
    await act(async () => {
      btn("Agent Memory")?.click();
      await flush();
    });
    await setInputValue(
      el.querySelectorAll("input")[0] as HTMLInputElement,
      "vix"
    );
    await act(async () => {
      btn("Search")?.click();
      await flush();
    });
    const memInputs = el.querySelectorAll("input");
    await setInputValue(memInputs[1] as HTMLInputElement, "regime-notes");
    await setInputValue(memInputs[2] as HTMLInputElement, "QQQ");
    await setInputValue(memInputs[3] as HTMLInputElement, "new-key");
    await setInputValue(memInputs[4] as HTMLInputElement, "New observation");
    await setInputValue(memInputs[5] as HTMLInputElement, "vol, regime");
    await act(async () => {
      el.querySelector("form")?.dispatchEvent(
        new Event("submit", { bubbles: true, cancelable: true })
      );
      await flush();
    });
    expect(gw.upsertMemory).toHaveBeenCalled();
    await act(async () => {
      btn("Archive")?.click();
      await flush();
    });
    await act(async () => {
      el.querySelector<HTMLButtonElement>(
        'button[aria-label^="Delete memory"]'
      )?.click();
      await flush();
    });

    // Switch to Steering tab
    await act(async () => {
      btn("Subagent Steering")?.click();
      await flush();
    });
    const steerInputs = el.querySelectorAll("input");
    await setInputValue(steerInputs[0] as HTMLInputElement, "run-p1");
    await setInputValue(steerInputs[1] as HTMLInputElement, "run-p1-sub-a");
    await setInputValue(steerInputs[2] as HTMLInputElement, "Tighten scope");
    expect(el.querySelector("select")).toBeNull();
    const steerCombo = el.querySelector<HTMLButtonElement>(
      '[role="combobox"][aria-label="Kind"]'
    );
    await act(async () => {
      steerCombo?.click();
      await flush();
    });
    await act(async () => {
      el.querySelector<HTMLButtonElement>(
        '[role="option"][data-option-value="constrain"]'
      )?.click();
      await flush();
    });
    await act(async () => {
      el.querySelector("form")?.dispatchEvent(
        new Event("submit", { bubbles: true, cancelable: true })
      );
      await flush();
    });
    expect(gw.sendSteering).toHaveBeenCalled();
    await act(async () => {
      btn("Acknowledge")?.click();
      await flush();
    });
    await act(async () => {
      btn("Supersede")?.click();
      await flush();
    });
  });

  it("renders empty states for alerts, memory, and steering and surfaces mutation errors", async () => {
    const emptyGw = makeGateway({
      evaluateNow: vi.fn(async () => {
        throw new Error("Eval boom");
      }),
      listEvents: vi.fn(async () => ({ events: [] })),
      listMemory: vi.fn(async () => ({ entries: [] })),
      listRules: vi.fn(async () => ({ rules: [] })),
      listSteering: vi.fn(async () => ({ directives: [] })),
    });
    const alertsEl = await mount(
      <AgentProductionSection gateway={emptyGw} initialTab="alerts" />
    );
    expect(alertsEl.textContent).toContain(
      "No agent alert rules configured yet."
    );
    const evalBtn = [...alertsEl.querySelectorAll("button")].find((b) =>
      b.textContent?.includes("Evaluate now")
    );
    await act(async () => {
      evalBtn?.click();
      await flush();
    });
    expect(alertsEl.textContent).toContain("Eval boom");

    const memEl = await mount(
      <AgentProductionSection gateway={emptyGw} initialTab="memory" />
    );
    expect(memEl.textContent).toContain(
      "No active agent memory entries found."
    );

    const steerEl = await mount(
      <AgentProductionSection gateway={emptyGw} initialTab="steering" />
    );
    expect(steerEl.textContent).toContain("No steering directives recorded.");

    // Forbidden error during mutation transitions panel to OperatorAccessRequired
    const forbidActionGw = makeGateway({
      evaluateNow: vi.fn(async () => {
        throw { code: "FORBIDDEN" };
      }),
    });
    const forbidEl = await mount(
      <AgentProductionSection gateway={forbidActionGw} initialTab="alerts" />
    );
    const forbidBtn = [...forbidEl.querySelectorAll("button")].find((b) =>
      b.textContent?.includes("Evaluate now")
    );
    await act(async () => {
      forbidBtn?.click();
      await flush();
    });
    expect(forbidEl.textContent).toContain("Operator access required");
  });

  it("keeps panels mounted during evaluate/search refresh, blocks negative weights, and ignores stale responses", async () => {
    // 1. Evaluate now keeps AlertsPanel mounted so lastEval banner remains visible
    const evalGw = makeGateway();
    const alertsEl = await mount(
      <AgentProductionSection gateway={evalGw} initialTab="alerts" />
    );
    const evalBtn = [...alertsEl.querySelectorAll("button")].find((b) =>
      b.textContent?.includes("Evaluate now")
    );
    await act(async () => {
      evalBtn?.click();
      await flush();
    });
    expect(alertsEl.textContent).toContain("Evaluated 1 rule");

    // 2. Typing in Search memory does NOT auto-reload until Search button clicked, and errors keep panel mounted
    let failNextMem = false;
    const memGw = makeGateway({
      listMemory: vi.fn(async () => {
        if (failNextMem) throw new Error("Refresh failed");
        return { entries: [SAMPLE_MEMORY] };
      }),
    });
    const memEl = await mount(
      <AgentProductionSection gateway={memGw} initialTab="memory" />
    );
    expect(memGw.listMemory).toHaveBeenCalledTimes(1);
    const searchInput = memEl.querySelector("input") as HTMLInputElement;
    await setInputValue(searchInput, "vix");
    expect(memGw.listMemory).toHaveBeenCalledTimes(1);
    const searchBtn = [...memEl.querySelectorAll("button")].find(
      (b) => b.textContent?.trim() === "Search"
    );
    await act(async () => {
      searchBtn?.click();
      await flush();
    });
    expect(memGw.listMemory).toHaveBeenCalledTimes(2);
    failNextMem = true;
    await act(async () => {
      searchBtn?.click();
      await flush();
    });
    expect(memEl.textContent).toContain("Refresh failed");
    expect(memEl.textContent).toContain("vix-term");

    // 3. Negative rollout weight keeps submit disabled even when sum is 10,000
    const rolloutGw = makeGateway();
    const rolloutEl = await mount(
      <AgentProductionSection gateway={rolloutGw} initialTab="rollouts" />
    );
    const rInputs = rolloutEl.querySelectorAll("input");
    await setInputValue(rInputs[3] as HTMLInputElement, "-2000");
    await setInputValue(rInputs[4] as HTMLInputElement, "12000");
    const createBtn = [...rolloutEl.querySelectorAll("button")].find((b) =>
      b.textContent?.includes("Create rollout")
    ) as HTMLButtonElement;
    expect(createBtn.disabled).toBe(true);

    // 4. Stale slow tab response after switching tabs is ignored
    const slowRollouts = deferred<{ experiments: (typeof SAMPLE_ROLLOUT)[] }>();
    const raceGw = makeGateway({
      listRollouts: vi.fn(() => slowRollouts.promise),
    });
    const raceEl = await mount(
      <AgentProductionSection gateway={raceGw} initialTab="rollouts" />
    );
    const alertsTab = [...raceEl.querySelectorAll("button")].find((b) =>
      b.textContent?.includes("Alerts")
    );
    await act(async () => {
      alertsTab?.click();
      await flush();
    });
    await act(async () => {
      slowRollouts.resolve({ experiments: [SAMPLE_ROLLOUT] });
      await flush();
    });
    expect(raceEl.textContent).toContain("High error rate");
  });
});
