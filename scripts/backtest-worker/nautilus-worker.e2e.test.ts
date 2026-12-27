import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

import { runOptionsBacktest } from "../../packages/academy/src/backtest.ts";
import type { StructureId } from "../../packages/academy/src/schema.ts";
import { academyEngineResult } from "../../packages/api/src/academy-engine-result.ts";
import { COST_PROFILE_PRESETS } from "../../packages/api/src/backtest-costs.ts";
import { buildBacktestRunReport } from "../../packages/api/src/backtest-run-report.ts";
import {
  BACKTEST_RUN_NAUTILUS_ENGINE,
  BacktestRunEngineCompleteManyInputSchema,
} from "../../packages/api/src/contracts/backtest-runs.ts";
import {
  compareEngineResults,
  typescriptSide,
} from "../../packages/api/src/engine-comparison.ts";
import {
  barsInPositionOf,
  type InstantRunResult,
  runInstantBacktest,
  summarize,
} from "../../packages/api/src/instant-backtest-engine.ts";
import {
  type OptionsDatasetRows,
  optionsDatasetFromRows,
  runOptionsDefinition,
} from "../../packages/api/src/options-engine/index.ts";
import { engineStatsMismatch } from "../../packages/api/src/server/backtest-run-engine.ts";
import { StrategyDefinitionSchema } from "../../packages/api/src/strategy-dsl.ts";
import {
  isExecutableFile,
  type NautilusWorkerIo,
  runCommand,
  runNautilusWorker,
  sleep,
} from "./nautilus-worker.ts";

// End to end with the real engine: the worker runs `python -m nautilus_backtest batch - -` from
// VERTEX_NAUTILUS_PYTHON (a venv with services/research/requirements-nautilus-linux-py312.lock),
// in two engine processes, against an in-process fake API that hands out one batch. The fake API
// checks the posted items with the contract schema, recomputes the stats as the API does and
// builds the report with the API code. Without VERTEX_NAUTILUS_PYTHON the suite does not run (the
// base CI lane has no Nautilus; the Python Nautilus lane covers the engine itself).

const python = process.env["VERTEX_NAUTILUS_PYTHON"]?.trim() || undefined;
const DAY_MS = 86_400_000;
const SIZE = 400;
const SHA = "b".repeat(64);

const close = Array.from(
  { length: SIZE },
  (_, index) => 100 + index * 0.05 + 10 * Math.sin(index / 20)
);
const bars = {
  c: close,
  h: close.map((value) => value + 1),
  l: close.map((value) => value - 1),
  o: close.map(
    (value, index) => (index === 0 ? value : close[index - 1]) as number
  ),
  t: close.map((_, index) => index * DAY_MS),
};
const columns = {
  c: Float64Array.from(bars.c),
  h: Float64Array.from(bars.h),
  l: Float64Array.from(bars.l),
  o: Float64Array.from(bars.o),
  t: Float64Array.from(bars.t),
};
const profile = COST_PROFILE_PRESETS["ibkr-pro-fixed-us-stock"];
const spec = {
  costBps: 5,
  costProfile: profile,
  from: "1970-01-01",
  initialCapital: 50_000,
  rule: { fast: 5, kind: "smaCross" as const, slow: 30 },
  stopLossPct: 3,
  symbol: "SPY",
  takeProfitPct: 6,
  timeframe: "1d" as const,
  to: "1971-02-04",
};

/** The synthetic daily rows and options definitions of the Python golden runs (qc_ports). */
const optionsFixture = (name: string): unknown =>
  JSON.parse(
    readFileSync(
      new URL(
        `../../services/research/tests/fixtures/qc_ports/${name}`,
        import.meta.url
      ),
      "utf8"
    )
  );

const optionsRows = (): OptionsDatasetRows => {
  const golden = optionsFixture("portfolio_golden.json") as {
    calendar: string[];
    rows: Record<string, Record<string, unknown>>;
  };
  // The fixture's shorthands: dates "calendar" = the SPY dates, "close" = the close column. As in
  // the store, a series has a close on each of its days, and null for a price that it does not have.
  return Object.fromEntries(
    Object.entries(golden.rows).map(([id, row]) => {
      const close = row["close"] as (number | null)[];
      const column = (key: string): readonly unknown[] => {
        const values = row[key];
        if (values === "calendar") return golden.calendar;
        if (values === "close") return close;
        return (values as unknown[] | undefined) ?? close.map(() => null);
      };
      return [
        id,
        Object.fromEntries(
          ["adjClose", "close", "dates", "high", "low", "open"].map((key) => [
            key,
            column(key).filter((_, index) => close[index] !== null),
          ])
        ),
      ];
    })
  ) as unknown as OptionsDatasetRows;
};

const fakeApi = (runs: readonly unknown[]) => {
  const queue = [...runs];
  const posted: { path: string; input: unknown }[] = [];
  const post = async (url: string, init: RequestInit): Promise<Response> => {
    const path = new URL(url).pathname.replace("/api/orpc/", "");
    const input = (JSON.parse(String(init.body)) as { json: unknown }).json;
    posted.push({ input, path });
    if (path.endsWith("/claim"))
      return Response.json({
        json: { batch: queue.shift() ?? null, run: null },
      });
    const items = (input as { items: { id: string; error?: string }[] }).items;
    return Response.json({
      json: {
        outcomes: items.map((item) => ({
          id: item.id,
          status: item.error === undefined ? "succeeded" : "failed",
        })),
      },
    });
  };
  return { post, posted };
};

const ioFor = (post: NautilusWorkerIo["post"]): NautilusWorkerIo => ({
  canExecute: isExecutableFile,
  env: {
    VERTEX_AGENT_API_KEY: "test-key",
    VERTEX_NAUTILUS_PYTHON: python,
    VERTEX_ORIGIN: "https://vertex.example.test",
    VERTEX_WORKER_PAUSE_FILE: "/nonexistent/vertex-nautilus-worker.pause",
    VERTEX_WORKER_PROCESSES: "2",
    VERTEX_WORKER_RESTART_LOCK: "/nonexistent/vertex-web-restart.lock",
  },
  fileAgeMs: () => null,
  hostname: "rig-test",
  post,
  researchDir: fileURLToPath(
    new URL("../../services/research/", import.meta.url)
  ),
  restartLock: async () => "free",
  runCommand,
  signal: new AbortController().signal,
  sleep,
  stderr: { write: () => undefined },
  stdout: { write: () => undefined },
});

describe.skipIf(python === undefined)(
  "nautilus worker with the real engine",
  () => {
    it("posts a result that passes the contract and builds the same trades as the API engine", {
      timeout: 120_000,
    }, async () => {
      const costs = { capital: spec.initialCapital, profile };
      const api = fakeApi([
        {
          bars,
          runs: [
            {
              costs,
              end: SIZE,
              first: 0,
              id: "run-1",
              sectorQuadrants: null,
              spec,
            },
            // The second half of the bars, in the other engine process.
            {
              costs,
              end: SIZE,
              first: SIZE / 2,
              id: "run-2",
              sectorQuadrants: null,
              spec,
            },
          ],
          seriesSha256: SHA,
        },
      ]);
      expect(await runNautilusWorker(["--once"], ioFor(api.post))).toBe(0);
      const complete = api.posted.find((call) =>
        call.path.endsWith("/completeMany")
      );
      const many = BacktestRunEngineCompleteManyInputSchema.parse(
        complete?.input
      );
      expect(many.engine).toBe(BACKTEST_RUN_NAUTILUS_ENGINE);
      const [input, half] = many.items;
      if (
        input === undefined ||
        !("result" in input) ||
        "kind" in input.result ||
        half === undefined ||
        !("result" in half)
      )
        throw new Error("expected two equity results");
      expect(input).toMatchObject({ id: "run-1", seriesSha256: SHA });
      expect(input.result.equity).toHaveLength(SIZE);
      expect(half.result.equity).toHaveLength(SIZE / 2);
      expect(input.engineRun).toMatchObject({
        gpu: "not used (Nautilus engine is CPU-only)",
        host: "rig-test",
        processCases: 1,
        processes: 2,
      });
      expect(input.engineRun?.cpuMs).toBeGreaterThan(0);
      expect(input.engineRun?.wallMs).toBeGreaterThan(0);

      // The API recomputes the stats from the equity and trades; Nautilus must agree.
      const equity = Float64Array.from(input.result.equity);
      const trades = input.result.trades as InstantRunResult["trades"];
      const stats = summarize(
        columns,
        equity,
        trades,
        barsInPositionOf(trades)
      );
      expect(engineStatsMismatch(input.result.stats, stats)).toBeNull();
      expect(
        new Set(trades.map((trade) => trade.exitReason)).size
      ).toBeGreaterThan(1);

      const report = buildBacktestRunReport(
        columns,
        { equity, stats, trades },
        spec.initialCapital,
        profile
      );
      expect(report.bars).toBe(SIZE);
      expect(report.metrics.totalTrades).toBeGreaterThan(0);
      expect(report.costs?.profileId).toBe(profile.id);

      const typescript = runInstantBacktest(columns, {
        costBps: spec.costBps,
        costs: { capital: spec.initialCapital, profile },
        rule: spec.rule,
        stopLossPct: spec.stopLossPct,
        takeProfitPct: spec.takeProfitPct,
      });
      const shape = (
        trades: readonly Readonly<{
          entryIndex: number;
          exitIndex: number;
          exitReason: string;
        }>[]
      ) =>
        trades.map(({ entryIndex, exitIndex, exitReason }) => ({
          entryIndex,
          exitIndex,
          exitReason,
        }));
      expect(shape(input.result.trades)).toEqual(shape(typescript.trades));
    });

    it("runs an Academy rule on Nautilus option instruments; no differences to the TypeScript Academy engine", {
      timeout: 120_000,
    }, async () => {
      const capital = 100_000;
      // Implied volatility on most bars; a missing value (null) is modelled by both engines.
      const iv = close.map((_, index) =>
        index % 25 === 3 ? null : 0.18 + 0.04 * Math.sin(index / 30)
      );
      const academySpec = (structure: StructureId, withIv: boolean) => ({
        costBps: 0,
        from: "1970-01-01",
        initialCapital: capital,
        rule: {
          ...(withIv ? { iv } : {}),
          kind: "academy" as const,
          rules: { riskPct: 8 },
          structure,
        },
        stopLossPct: 0,
        symbol: "SPY",
        takeProfitPct: 0,
        timeframe: "1d" as const,
        to: "1971-02-04",
      });
      const cases = [
        { id: "run-condor", structure: "iron_condor" as const, withIv: true },
        { id: "run-pmcc", structure: "pmcc" as const, withIv: false },
      ];
      const api = fakeApi([
        {
          bars,
          runs: cases.map(({ id, structure, withIv }) => ({
            costs: null,
            end: SIZE,
            first: 0,
            id,
            sectorQuadrants: null,
            spec: academySpec(structure, withIv),
          })),
          seriesSha256: SHA,
        },
      ]);
      expect(await runNautilusWorker(["--once"], ioFor(api.post))).toBe(0);
      const many = BacktestRunEngineCompleteManyInputSchema.parse(
        api.posted.find((call) => call.path.endsWith("/completeMany"))?.input
      );
      for (const { id, structure, withIv } of cases) {
        const item = many.items.find((entry) => entry.id === id);
        if (item === undefined || !("result" in item) || "kind" in item.result)
          throw new Error(`expected an equity result for ${id}`);
        const equity = Float64Array.from(item.result.equity);
        const trades = item.result.trades as InstantRunResult["trades"];
        expect(equity).toHaveLength(SIZE);
        // The API recomputes the stats from the equity and trades; the worker result must agree.
        const stats = summarize(
          columns,
          equity,
          trades,
          barsInPositionOf(trades)
        );
        expect(engineStatsMismatch(item.result.stats, stats)).toBeNull();
        expect(
          buildBacktestRunReport(
            columns,
            { equity, stats, trades },
            capital,
            undefined
          ).bars
        ).toBe(SIZE);

        const typescript = academyEngineResult(
          runOptionsBacktest({
            bars: {
              c: bars.c,
              t: bars.t,
              ...(withIv ? { iv: iv.map((value) => value ?? Number.NaN) } : {}),
            },
            capital,
            rules: { riskPct: 8 },
            structure,
          }),
          columns,
          capital
        );
        if (typescript === null) throw new Error("expected an engine result");
        expect(typescript.trades.length).toBeGreaterThan(3);
        expect(
          compareEngineResults(
            typescriptSide(typescript, { wallMs: 1 }, "test"),
            { stats, trades }
          )
        ).toEqual({ items: [], ok: true });
      }
    });

    // The API refuses an options result that differs from its own run. A worker with older pricing
    // code than the live API failed every options run this way until 2026-12-26.
    it("runs an options definition to the ledger that the API computes on the same rows", {
      timeout: 120_000,
    }, async () => {
      const { cases } = optionsFixture("portfolio_definitions.json") as {
        cases: { definition: unknown; start: string }[];
      };
      const [example] = cases;
      if (example === undefined) throw new Error("expected a golden case");
      const definition = StrategyDefinitionSchema.parse(example.definition);
      const rows = optionsRows();
      const spy = rows["SPY"] as unknown as Record<
        "close" | "high" | "low" | "open",
        number[]
      > & { dates: string[] };
      const first = spy.dates.findIndex((date) => date >= example.start);
      const to = spy.dates.at(-1) as string;
      const from = (values: readonly number[]) => values.slice(first);
      const size = spy.dates.length - first;
      const capital = 100_000;
      const api = fakeApi([
        {
          bars: {
            c: from(spy.close),
            h: from(spy.high),
            l: from(spy.low),
            o: from(spy.open),
            t: spy.dates
              .slice(first)
              .map((date) => Date.parse(`${date}T00:00:00.000Z`)),
          },
          runs: [
            {
              costs: null,
              end: size,
              first: 0,
              id: "run-options",
              sectorQuadrants: null,
              spec: {
                costBps: 0,
                from: example.start,
                initialCapital: capital,
                rule: { definition, kind: "dsl" },
                stopLossPct: 0,
                symbol: "SPY",
                takeProfitPct: 0,
                timeframe: "1d",
                to,
              },
            },
          ],
          series: rows,
          seriesSha256: SHA,
        },
      ]);
      expect(await runNautilusWorker(["--once"], ioFor(api.post))).toBe(0);
      const many = BacktestRunEngineCompleteManyInputSchema.parse(
        api.posted.find((call) => call.path.endsWith("/completeMany"))?.input
      );
      const [item] = many.items;
      if (item === undefined || !("result" in item) || !("kind" in item.result))
        throw new Error(`expected an options result: ${JSON.stringify(item)}`);
      const { result: ledger } = runOptionsDefinition(
        definition,
        optionsDatasetFromRows(rows),
        { capital, end: to, start: example.start, symbol: "SPY" }
      );
      expect(ledger.trades.length).toBeGreaterThan(3);
      expect(item.result.dates).toEqual(ledger.dates);
      expect(item.result.trades).toHaveLength(ledger.trades.length);
      for (const [index, trade] of ledger.trades.entries())
        expect(item.result.trades[index]).toMatchObject({
          contracts: trade.contracts,
          entryDate: trade.entryDate,
          entryPrice: expect.closeTo(trade.entryPrice, 6),
          exitDate: trade.exitDate,
          exitPrice: expect.closeTo(trade.exitPrice, 6),
          pnl: expect.closeTo(trade.pnl, 1),
          structure: trade.structure,
        });
      expect(item.result.equity).toHaveLength(ledger.equity.length);
      for (const [index, value] of ledger.equity.entries())
        expect(item.result.equity[index]).toBeCloseTo(value, 1);
    });

    it("fails a run with the engine input error message", {
      timeout: 120_000,
    }, async () => {
      const api = fakeApi([
        {
          bars,
          runs: [
            {
              costs: null,
              end: 1,
              first: 0,
              id: "run-1",
              sectorQuadrants: null,
              spec: { ...spec, costProfile: undefined },
            },
          ],
          seriesSha256: SHA,
        },
      ]);
      expect(await runNautilusWorker(["--once"], ioFor(api.post))).toBe(0);
      expect(api.posted.at(-1)).toEqual({
        input: {
          engine: BACKTEST_RUN_NAUTILUS_ENGINE,
          items: [{ error: "At least 2 bars needed", id: "run-1" }],
        },
        path: "backtestRuns/engine/completeMany",
      });
    });
  }
);
