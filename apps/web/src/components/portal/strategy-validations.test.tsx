// @vitest-environment jsdom
import {
  type ApiClient,
  type InstantBacktestSeries,
  STRATEGY_TEMPLATES,
  StrategyDefinitionSchema,
  type StrategyValidationReport,
  type StrategyValidationRun,
  type StrategyValidationSubmitInput,
  StrategyValidationSubmitInputSchema,
} from "@darkfactory/api";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

import {
  LAB_VALIDATION_REPORT,
  LAB_VALIDATION_ROWS,
  LAB_VALIDATION_RUN,
} from "../../lab/fixtures/strategy-validation.ts";
import {
  createStrategyValidationsGateway,
  StrategyValidations,
  type StrategyValidationsGateway,
} from "./strategy-validations.tsx";
import {
  caseCount,
  curveChart,
  DEFAULT_VALIDATION_FORM,
  gateLabel,
  signedPercent,
  toValidationInput,
  type ValidationForm,
  withSeries,
} from "./strategy-validations-model.ts";

const testGlobal = globalThis as typeof globalThis & {
  IS_REACT_ACT_ENVIRONMENT?: boolean;
};
beforeAll(() => {
  testGlobal.IS_REACT_ACT_ENVIRONMENT = true;
});
afterAll(() => {
  delete testGlobal.IS_REACT_ACT_ENVIRONMENT;
});
const roots: Root[] = [];
beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(async () => {
  for (const root of roots.splice(0)) await act(async () => root.unmount());
  document.body.replaceChildren();
  window.history.replaceState(null, "", "/");
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

const DAY_MS = 86_400_000;
const SPY: InstantBacktestSeries = {
  barCount: 4000,
  firstT: 0,
  importedAt: "2026-10-18T00:00:00.000Z",
  lastT: 4000 * DAY_MS,
  source: "Test daily source",
  sourceSha256: "e".repeat(64),
  symbol: "SPY",
  timeframe: "1d",
};
const QQQ = { ...SPY, firstT: 100 * DAY_MS, symbol: "QQQ" };
const template = StrategyDefinitionSchema.parse(STRATEGY_TEMPLATES.smaCross);
const row = LAB_VALIDATION_ROWS[0] as (typeof LAB_VALIDATION_ROWS)[number];
const NO_REPORT = {
  gateFailed: null,
  gateStatus: null,
  outOfSampleReturn: null,
  outOfSampleSharpe: null,
};

const apiError = (code: string, message = "server text") =>
  Object.assign(new Error(message), { code });

const gatewayOf = (
  overrides: Partial<StrategyValidationsGateway> = {}
): StrategyValidationsGateway => ({
  definition: async (id) => ({
    history: [],
    revision: {
      createdAt: new Date(0),
      definition: template,
      id,
      name: template.name,
      note: null,
      revision: 1,
      sha256: "a".repeat(64),
    },
  }),
  definitions: async () => [
    {
      id: "def-1",
      name: "First rule",
      revision: 1,
      sha256: "a".repeat(64),
      updatedAt: new Date(0),
    },
    {
      id: "def-2",
      name: "Second rule",
      revision: 1,
      sha256: "b".repeat(64),
      updatedAt: new Date(0),
    },
  ],
  get: async () => LAB_VALIDATION_RUN,
  list: async () => LAB_VALIDATION_ROWS,
  series: async () => [SPY, { ...SPY, timeframe: "1m" }, QQQ],
  submit: async () => ({
    ...LAB_VALIDATION_RUN,
    id: "sv-new",
    report: null,
    status: "queued",
  }),
  ...overrides,
});

const settle = (action: () => unknown = () => undefined) =>
  act(async () => {
    action();
    await vi.advanceTimersByTimeAsync(0);
  });

const mount = async (gateway: StrategyValidationsGateway, pollMs?: number) => {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  roots.push(root);
  await settle(() =>
    root.render(
      <StrategyValidations
        gateway={gateway}
        {...(pollMs === undefined ? {} : { pollMs })}
      />
    )
  );
};

const text = () => document.body.textContent ?? "";
const button = (label: string) =>
  [...document.querySelectorAll("button")].find(
    (node) =>
      node.textContent === label || node.getAttribute("aria-label") === label
  ) as HTMLButtonElement;
const click = (label: string) => settle(() => button(label).click());
const field = (label: string) => {
  const target = [...document.querySelectorAll("label")].find(
    (node) => node.textContent === label
  );
  return document.getElementById(
    target?.getAttribute("for") ?? ""
  ) as HTMLInputElement;
};
const type = (label: string, value: string) =>
  settle(() => {
    const element = field(label);
    Object.getOwnPropertyDescriptor(
      HTMLInputElement.prototype,
      "value"
    )?.set?.call(element, value);
    element.dispatchEvent(new Event("input", { bubbles: true }));
    element.dispatchEvent(new Event("change", { bubbles: true }));
  });
const choose = async (label: string, value: string) => {
  await settle(() => field(label).click());
  await settle(() =>
    document
      .querySelector<HTMLButtonElement>(
        `[role="option"][data-option-value="${value}"]`
      )
      ?.click()
  );
};

const form = (patch: Partial<ValidationForm> = {}): ValidationForm => ({
  ...withSeries(DEFAULT_VALIDATION_FORM, SPY),
  name: "Test",
  priorCount: "0",
  ...patch,
});

describe("validation form model", () => {
  const none = new Map();

  it("makes one case for each useful combination of the lists", () => {
    const lists = { ...DEFAULT_VALIDATION_FORM.lists };
    expect(caseCount(form())).toBe(9);
    const crossed = toValidationInput(
      form({ lists: { ...lists, fast: "10, 50,, 10, 010", slow: "50" } }),
      none
    );
    expect(crossed).toMatchObject({
      input: {
        cases: [
          {
            id: "fast 10, slow 50",
            rule: { fast: 10, kind: "smaCross", slow: 50 },
          },
        ],
        from: "1970-01-01",
        priorTrials: { count: 0, sharpeVariance: null },
      },
    });
    expect(caseCount(form({ ruleKind: "breakout" }))).toBe(8);
    expect(
      toValidationInput(form({ ruleKind: "breakout" }), none)
    ).toMatchObject({
      input: {
        cases: expect.arrayContaining([
          {
            id: "entry 55, exit 20, trend 0",
            rule: {
              entryLookback: 55,
              exitLookback: 20,
              kind: "breakout",
              trendSma: 0,
            },
          },
        ]),
      },
    });
  });

  it("says what to correct", () => {
    const errorOf = (patch: Partial<ValidationForm>) =>
      toValidationInput(form(patch), none);
    const lists = { ...DEFAULT_VALIDATION_FORM.lists };
    expect(errorOf({ priorCount: " " })).toEqual({
      error:
        "Enter how many variants of this idea were tried before. Enter 0 if there were none.",
    });
    expect(errorOf({ lists: { ...lists, fast: "" } })).toMatchObject({
      error: expect.stringContaining("make no case"),
    });
    expect(errorOf({ ruleKind: "dsl" })).toEqual({
      error: "Choose at least one saved definition.",
    });
    expect(
      errorOf({
        lists: {
          ...lists,
          fast: Array.from({ length: 65 }, (_, index) => index + 1).join(","),
          slow: "300",
        },
      })
    ).toEqual({ error: "The value lists make 65 cases. The limit is 64." });
    expect(errorOf({ lists: { ...lists, fast: "10, 2O, 50" } })).toEqual({
      error: "“2O” is not a whole number of bars.",
    });
    expect(errorOf({ name: " " })).toMatchObject({
      error: expect.stringMatching(/^Name: /u),
    });
    expect(errorOf({ priorCount: "3" })).toEqual({
      error:
        "Variants tried before: A count above 0 needs the variance of the Sharpe ratios",
    });
    expect(errorOf({ priorCount: "3", priorVariance: "0.0002" })).toMatchObject(
      {
        input: { priorTrials: { count: 3, sharpeVariance: 0.0002 } },
      }
    );
  });

  it("tells an incomplete gate from a failed one", () => {
    expect(gateLabel("fail", 2)).toBe("Fail");
    expect(gateLabel("fail", 0)).toBe("Incomplete");
    expect(gateLabel("pass", 0)).toBe("Pass");
    expect(gateLabel("pilot-only", 0)).toBe("Pilot only");
  });

  it("draws at most about 600 points and a flat line for equal values", () => {
    const size = 2000;
    const t = Array.from({ length: size }, (_, index) => index);
    const strategy = t.map((index) => 1 + index / size);
    const chart = curveChart({ buyHold: t.map(() => 1), strategy, t }, 100, 50);
    expect(chart.strategy.match(/[ML]/gu)?.length).toBeLessThan(602);
    expect(chart.strategy).toMatch(/^M0\.0,50\.0L.*L100\.0,0\.0$/u);
    expect(
      curveChart({ buyHold: [1, 1], strategy: [1, 1], t: [0, 1] }, 100, 50)
        .strategy
    ).toBe("M0.0,50.0L100.0,50.0");
    expect(signedPercent(-0.1234)).toBe("-12.3%");
  });
});

describe("StrategyValidations", () => {
  it("starts a run with the values of the form and opens it", async () => {
    const sent: StrategyValidationSubmitInput[] = [];
    const base = gatewayOf();
    let queued = false;
    const waiting: StrategyValidationRun = {
      ...LAB_VALIDATION_RUN,
      id: "sv-new",
      report: null,
      status: "queued",
    };
    await mount(
      gatewayOf({
        get: async () => waiting,
        list: async () =>
          queued
            ? [{ ...row, ...NO_REPORT, id: "sv-new", status: "queued" }]
            : [],
        submit: async (input) => {
          sent.push(input);
          queued = true;
          return await base.submit(input);
        },
      })
    );
    expect(text()).toContain("No validations.");
    await click("New validation");
    await click("Start validation");
    expect(document.querySelector('[role="alert"]')?.textContent).toContain(
      "Enter how many variants"
    );
    expect(sent).toEqual([]);

    await type("Name", "SMA cross on QQQ");
    await choose("Strategy family", "macro-regime");
    await choose("Symbol (daily bars)", "QQQ");
    await type("Fast averages (bars)", "10");
    await type("Slow averages (bars)", "100");
    expect(document.querySelector("[data-case-count]")?.textContent).toBe(
      "1 case"
    );
    await type("From", "1971-01-01");
    await type("To", "1979-01-01");
    await type("Cost per side (bps)", "7.5");
    await type("Variants tried before", "4");
    await type("Variance of their Sharpe ratios", "0.0001");
    await type("Train window (bars)", "500");
    await type("Test window (bars)", "120");
    await type("Warm-up (bars)", "200");
    await click("Start validation");
    expect(sent).toHaveLength(1);
    expect(StrategyValidationSubmitInputSchema.parse(sent[0])).toMatchObject({
      cases: [{ id: "fast 10, slow 100" }],
      costBps: 7.5,
      family: "macro-regime",
      from: "1971-01-01",
      name: "SMA cross on QQQ",
      priorTrials: { count: 4, sharpeVariance: 0.0001 },
      settings: { testBars: 120, trainBars: 500, warmupBars: 200 },
      symbol: "QQQ",
      to: "1979-01-01",
    });
    expect(window.location.search).toBe("?validation=sv-new");
    expect(text()).toContain("Queued. The research worker takes it");
    expect(document.querySelector("form")).toBeNull();
  });

  it("validates saved definitions, one case each", async () => {
    const submit = vi.fn(gatewayOf().submit);
    await mount(gatewayOf({ submit }));
    await click("New validation");
    await choose("Rule", "dsl");
    await type("Name", "Definitions");
    await type("Variants tried before", "0");
    const boxes = () => [
      ...document.querySelectorAll<HTMLInputElement>('[type="checkbox"]'),
    ];
    await settle(() => boxes()[0]?.click());
    await settle(() => boxes()[1]?.click());
    await settle(() => boxes()[0]?.click());
    await click("Start validation");
    expect(submit.mock.calls[0]?.[0].cases).toEqual([
      {
        id: `${template.name} (def-2)`,
        rule: { definition: template, kind: "dsl" },
      },
    ]);
  });

  it("shows a refused start and a form without stored data", async () => {
    await mount(
      gatewayOf({
        definitions: async () => [],
        series: async () => [],
        submit: async () => {
          throw apiError("BAD_REQUEST", "100 daily bars are too few");
        },
      })
    );
    await click("New validation");
    expect(text()).toContain("No stored daily bars");
    await type("Name", "Test");
    await type("Variants tried before", "0");
    await click("Start validation");
    expect(document.querySelector('[role="alert"]')?.textContent).toBe(
      "There are no stored daily bars to test on."
    );
    await choose("Rule", "dsl");
    expect(text()).toContain("No saved definitions.");
    await click("Close form");
    expect(document.querySelector("form")).toBeNull();
  });

  it("shows the reason of the server when it refuses the run", async () => {
    await mount(
      gatewayOf({
        submit: async () => {
          throw apiError("BAD_REQUEST", "100 daily bars are too few");
        },
      })
    );
    await click("New validation");
    await type("Name", "Test");
    await type("Variants tried before", "0");
    await click("Start validation");
    expect(text()).toContain("Rejected: 100 daily bars are too few");
    expect(button("Start validation").disabled).toBe(false);
  });

  it("follows a run until its report is there", async () => {
    let status: StrategyValidationRun["status"] = "running";
    let failing = false;
    const list = vi.fn(async () => {
      if (failing) throw new Error("web restart");
      return [{ ...row, ...(status === "succeeded" ? {} : NO_REPORT), status }];
    });
    const get = vi.fn(
      async (): Promise<StrategyValidationRun> => ({
        ...LAB_VALIDATION_RUN,
        report: status === "succeeded" ? LAB_VALIDATION_REPORT : null,
        status,
      })
    );
    window.history.replaceState(null, "", "/optimizations?validation=sv-demo");
    await mount(gatewayOf({ get, list }), 1000);
    expect(text()).toContain("Running since 2026-01-02 03:01 UTC");
    expect(get).toHaveBeenCalledTimes(1);

    // A failed poll keeps the list and the next one tries again.
    failing = true;
    await act(async () => vi.advanceTimersByTimeAsync(1000));
    expect(text()).toContain("Running since");
    failing = false;
    status = "succeeded";
    await act(async () => vi.advanceTimersByTimeAsync(1000));
    expect(text()).toContain("Gate: Fail");
    expect(get).toHaveBeenCalledTimes(2);

    // Nothing runs now, so nothing is polled.
    const calls = list.mock.calls.length;
    await act(async () => vi.advanceTimersByTimeAsync(10_000));
    expect(list).toHaveBeenCalledTimes(calls);

    await click("Close report");
    expect(window.location.search).toBe("");
    expect(text()).not.toContain("Gate: Fail");
  });

  it("shows the report with the gate first", async () => {
    await mount(gatewayOf());
    expect(text()).toContain("+104.5%");
    await click("Open SMA cross demo");
    const gate = document.querySelector("[data-validation-gate]");
    expect(gate?.getAttribute("data-validation-gate")).toBe("fail");
    expect(gate?.textContent).toContain("Minimum sample size");
    expect(gate?.textContent).toContain("which this run cannot test");
    expect(
      document.querySelector('svg[role="img"]')?.getAttribute("aria-label")
    ).toContain("strategy +104.5%, buy and hold");
    for (const part of [
      "Better than luck?",
      "Play forward",
      "Markets and years",
      "Walk-forward windows",
      "What this report cannot show",
    ])
      expect(text()).toContain(part);
  });

  it("loads the open run again with Open, also after a failed load", async () => {
    let offline = false;
    const get = vi.fn(async () => {
      if (offline) throw apiError("NOT_FOUND");
      return LAB_VALIDATION_RUN;
    });
    await mount(gatewayOf({ get }));
    await click("Open SMA cross demo");
    offline = true;
    await click("Open SMA cross demo");
    expect(text()).toContain("Record no longer exists. Reload.");
    offline = false;
    await click("Open SMA cross demo");
    expect(text()).toContain("Gate: Fail");
    expect(document.querySelector('[role="alert"]')).toBeNull();
    expect(get).toHaveBeenCalledTimes(3);
  });

  it("names every value that a report can lack", async () => {
    const report: StrategyValidationReport = {
      ...LAB_VALIDATION_REPORT,
      cases: [null, 3, 0].map((changedByLaterBars, index) => ({
        changedByLaterBars,
        decisionsSha256: "a",
        id: `case ${index}`,
        sharpe: 0,
        trades: 0,
      })),
      gate: {
        ...LAB_VALIDATION_REPORT.gate,
        failed: [],
        notTested: [],
        status: "pass",
      },
      otherCasesThatHold: null,
      outOfSample: {
        ...LAB_VALIDATION_REPORT.outOfSample,
        minimumTrackRecordBars: null,
        winRate: null,
      },
      overfitting: { ...LAB_VALIDATION_REPORT.overfitting, pbo: null },
    };
    await mount(
      gatewayOf({ get: async () => ({ ...LAB_VALIDATION_RUN, report }) })
    );
    await click("Open SMA cross demo");
    for (const part of [
      "No tested check failed.",
      "no length is enough",
      "Not defined: one case only",
      "Not defined: no closed trades",
      "Not measured",
      "3 bars changed",
      "None",
    ])
      expect(text()).toContain(part);
    expect(text()).not.toContain("which this run cannot test");
  });

  it("shows why a run failed", async () => {
    await mount(
      gatewayOf({
        get: async () => ({
          ...LAB_VALIDATION_RUN,
          error: "warmupBars is too small",
          report: null,
          status: "failed",
        }),
        list: async () => [{ ...row, ...NO_REPORT, status: "failed" }],
      })
    );
    expect(text()).toContain("No report");
    await click("Open SMA cross demo");
    expect(text()).toContain("Failed: warmupBars is too small");
  });

  it("shows errors of the reads, and nothing without operator access", async () => {
    let broken = true;
    await mount(
      gatewayOf({
        get: async () => {
          throw apiError("NOT_FOUND");
        },
        list: async () => {
          if (broken) throw apiError("STORAGE_ERROR", "no database");
          return LAB_VALIDATION_ROWS;
        },
        series: async () => {
          throw apiError("UNAUTHORIZED");
        },
      })
    );
    expect(text()).toContain("Storage error (503): no database");
    broken = false;
    await click("Retry");
    await click("Open SMA cross demo");
    expect(text()).toContain("Record no longer exists. Reload.");
    await click("New validation");
    expect(text()).toContain("Session expired. Sign in again.");
    await click("Open SMA cross demo");
    expect(text()).not.toContain("Session expired. Sign in again.");

    document.body.replaceChildren();
    await mount(
      gatewayOf({
        list: async () => {
          throw apiError("FORBIDDEN");
        },
      })
    );
    expect(text()).toBe("");
  });

  it("ignores the answer for a run that is no longer open", async () => {
    let answer: (run: StrategyValidationRun) => void = () => undefined;
    let refuse: (error: Error) => void = () => undefined;
    const pending = [
      new Promise<StrategyValidationRun>((resolve) => {
        answer = resolve;
      }),
      new Promise<StrategyValidationRun>((_resolve, reject) => {
        refuse = reject;
      }),
    ];
    const other = { ...row, id: "sv-2", name: "Other" };
    await mount(
      gatewayOf({
        get: () => pending.shift() ?? Promise.resolve(LAB_VALIDATION_RUN),
        list: async () => [row, other],
      })
    );
    await click("Open SMA cross demo");
    await click("Open Other");
    await click("Open SMA cross demo");
    await settle(() => {
      answer({ ...LAB_VALIDATION_RUN, report: null, status: "queued" });
      refuse(new Error("late"));
    });
    expect(text()).toContain("Gate: Fail");
    expect(document.querySelector('[role="alert"]')).toBeNull();
  });

  it("reads through the API client, in the browser too", async () => {
    const definitions = {
      get: vi.fn(),
      list: vi.fn(async () => ({ definitions: [] })),
    };
    const validations = {
      get: vi.fn(),
      list: vi.fn(async () => ({ runs: [] })),
      submit: vi.fn(),
    };
    const gateway = createStrategyValidationsGateway(
      () =>
        ({
          backtestRuns: { definitions, validations },
          instantBacktest: { series: async () => ({ series: [SPY] }) },
        }) as unknown as ApiClient
    );
    await gateway.definition("def-1");
    await gateway.get("sv-1");
    const input = {} as StrategyValidationSubmitInput;
    await gateway.submit(input);
    expect(definitions.get).toHaveBeenCalledWith({ id: "def-1" });
    expect(validations.get).toHaveBeenCalledWith({ id: "sv-1" });
    expect(validations.submit).toHaveBeenCalledWith(input);
    await expect(gateway.list()).resolves.toEqual([]);
    await expect(gateway.definitions()).resolves.toEqual([]);
    await expect(gateway.series()).resolves.toEqual([SPY]);

    const fetched = vi.fn(async () => {
      throw new Error("offline");
    });
    vi.stubGlobal("fetch", fetched);
    const container = document.createElement("div");
    const root = createRoot(container);
    roots.push(root);
    await settle(() => root.render(<StrategyValidations />));
    await settle();
    expect(fetched).toHaveBeenCalled();
  });
});
