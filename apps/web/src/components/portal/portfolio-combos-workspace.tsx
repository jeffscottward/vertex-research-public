"use client";

import {
  type ApiClient,
  BACKTEST_COMBO_SLOTS_MAX,
  type BacktestCombo,
  type BacktestComboInput,
  type BacktestRunSummary,
  type ComboNullReason,
  createApiClient,
} from "@darkfactory/api";
import {
  backtestUniverse,
  DEFAULT_BACKTEST_UNIVERSE_ID,
} from "@darkfactory/shared/universes";
import {
  Badge,
  Button,
  Input,
  Table,
  TableBody,
  TableCaption,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@darkfactory/ui";
import {
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
} from "react";

import {
  isOperatorAccessDenied,
  OperatorAccessRequired,
} from "./agent-ops-client.tsx";
import {
  cacheKey,
  createResultCache,
  currentSearch,
  readListParam,
  useDebouncedValue,
  writeQuery,
} from "./backtest-lab-query.ts";
import { describeMarketDataFailure } from "./market-data-client.ts";
import {
  ComboAlignmentNote,
  ComboEdgeTable,
} from "./portfolio-combos-edge.tsx";
import { TerminalSlider, TerminalSwitch } from "./quant-controls.tsx";

// Portfolio combos: pick finished backtest runs, give each a weight of one shared deposit and read
// the combined equity, drawdown overlap, return correlation and a robust/degrading verdict per slot.
// Each slot is pinned to its run's strategy revision. Research only; no order path.
// The page opens with a default set of runs already combined. The chosen runs live in the URL
// (`?runs=id,id`). Changes re-combine after a short pause; repeat requests come from a cache.

export interface PortfolioCombosGateway {
  readonly combine: (input: BacktestComboInput) => Promise<BacktestCombo>;
  readonly list: () => Promise<readonly BacktestRunSummary[]>;
}

export const createPortfolioCombosGateway = (
  client: ApiClient
): PortfolioCombosGateway => ({
  combine: (input) => client.backtestRuns.combine(input),
  // The newest runs, plus the newest finished run of each strategy, which many newer runs without
  // a strategy would push off the list.
  list: async () => {
    const [newest, strategies] = await Promise.all([
      client.backtestRuns.list({ limit: 100 }),
      client.backtestRuns.list({ latestPerStrategy: true, limit: 100 }),
    ]);
    const byId = new Map(
      [...newest.runs, ...strategies.runs].map((run) => [run.id, run])
    );
    return [...byId.values()].sort(
      (left, right) => right.createdAt.getTime() - left.createdAt.getTime()
    );
  },
});

/** Builds the API client on each call, so server rendering never reads `window`. */
export const createBrowserPortfolioCombosGateway =
  (): PortfolioCombosGateway => {
    const current = () =>
      createPortfolioCombosGateway(
        createApiClient({ baseUrl: window.location.origin })
      );
    return {
      combine: (input) => current().combine(input),
      list: () => current().list(),
    };
  };

const CHART_WIDTH = 960;
const CHART_HEIGHT = 240;

const money = new Intl.NumberFormat("en-US", {
  maximumFractionDigits: 2,
  minimumFractionDigits: 2,
});
// A null metric names its cause. Combos read finished runs only, so "run not finished" never
// applies here; the server sends why the number is not defined.
const NULL_REASON_TEXT: Readonly<Record<ComboNullReason, string>> = {
  "equity-at-zero": "Not defined: equity reached 0",
  flat: "Not defined: zero variance",
  "out-of-range": "Not defined: out of range",
  "short-span": "Not computed: span too short",
};

/** Text for a null combo metric; a server without the reason field gets its own wording. */
export const nullMetricText = (reason: ComboNullReason | undefined): string =>
  reason === undefined
    ? "Not computed: server sent no reason"
    : NULL_REASON_TEXT[reason];

const percent = (value: number | null, reason?: ComboNullReason): string =>
  value === null ? nullMetricText(reason) : `${(value * 100).toFixed(2)}%`;
const ratio = (value: number | null, reason?: ComboNullReason): string =>
  value === null ? nullMetricText(reason) : value.toFixed(2);

const ruleLabel = (rule: BacktestRunSummary["spec"]["rule"]): string => {
  if (rule.kind === "smaCross") return `SMA ${rule.fast}/${rule.slow}`;
  if (rule.kind === "breakout")
    return `Breakout ${rule.entryLookback}/${rule.exitLookback}`;
  if (rule.kind === "academy") return `Academy ${rule.structure}`;
  return `Definition ${rule.definition.name}`;
};

export const describeRun = (run: BacktestRunSummary): string => {
  const rule = ruleLabel(run.spec.rule);
  const name =
    run.strategySnapshot === null ? "" : `${run.strategySnapshot.name} `;
  return `${name}${run.spec.symbol} ${run.spec.timeframe} ${rule} ${run.spec.from}..${run.spec.to}`;
};

/** SVG path of the combined equity, scaled to the chart box. */
export const equityPath = (
  points: BacktestCombo["points"],
  width: number,
  height: number
): string => {
  if (points.length === 0) return "";
  const first = (points[0] as BacktestCombo["points"][number]).t;
  const span = Math.max(1, (points.at(-1)?.t as number) - first);
  const values = points.map((point) => point.equity);
  const low = Math.min(...values);
  const range = Math.max(1e-9, Math.max(...values) - low);
  return points
    .map(
      (point, index) =>
        `${index === 0 ? "M" : "L"}${(((point.t - first) / span) * width).toFixed(1)},${(height - ((point.equity - low) / range) * height).toFixed(1)}`
    )
    .join(" ");
};

/** How many runs the page combines when no runs are chosen. */
const DEFAULT_COMBO_SIZE = 4;
/** Fewest runs a combination takes (the combine contract needs one slot). */
const MIN_COMBO_RUNS = 1;
/** Pause after the last change before the page combines again. */
export const COMBO_DEBOUNCE_MS = 350;
const DEPOSIT_MAX = 1_000_000_000;
const WEIGHT_TOLERANCE = 1e-9;

const CORE7_MEMBERS = backtestUniverse(DEFAULT_BACKTEST_UNIVERSE_ID).members;
const CORE7_FUTURES = new Set(CORE7_MEMBERS.map((member) => member.symbol));
const CORE7_TWINS = new Set(CORE7_MEMBERS.map((member) => member.twin));

/** 0 for a Core 7 future, 1 for its ETF twin, 2 for any other symbol. */
export const symbolRank = (symbol: string): number => {
  if (CORE7_FUTURES.has(symbol)) return 0;
  return CORE7_TWINS.has(symbol) ? 1 : 2;
};

/**
 * The default runs: the newest finished runs (`runs` is newest first), Core 7 futures first,
 * then their ETF twins, then any symbol. Each symbol gets one run before a symbol repeats.
 */
export const defaultComboRunIds = (
  runs: readonly BacktestRunSummary[],
  size: number = DEFAULT_COMBO_SIZE
): string[] => {
  const ranked = [0, 1, 2].flatMap((rank) =>
    runs.filter((run) => symbolRank(run.spec.symbol) === rank)
  );
  const seen = new Set<string>();
  const firsts = ranked.filter((run) => {
    if (seen.has(run.spec.symbol)) return false;
    seen.add(run.spec.symbol);
    return true;
  });
  return [...firsts, ...ranked.filter((run) => !firsts.includes(run))]
    .slice(0, size)
    .map((run) => run.id);
};

/** Known run ids from `?runs=`; the default runs when fewer than the minimum remain. */
export const parseComboRuns = (
  search: string,
  runs: readonly BacktestRunSummary[]
): string[] => {
  const known = new Set(runs.map((run) => run.id));
  const ids = readListParam(search, "runs", BACKTEST_COMBO_SLOTS_MAX).filter(
    (id) => known.has(id)
  );
  return ids.length >= MIN_COMBO_RUNS ? ids : defaultComboRunIds(runs);
};

/** The newest finished run of each strategy, newest first (`runs` is newest first). */
const strategyRunIds = (runs: readonly BacktestRunSummary[]): string[] => {
  const seen = new Set<string>();
  return runs.flatMap((run) => {
    if (run.strategyId === null || seen.has(run.strategyId)) return [];
    seen.add(run.strategyId);
    return [run.id];
  });
};

/** An equal share of the deposit for each run, rounded down to the 0.01 weight step. */
export const equalWeights = (
  ids: readonly string[]
): Record<string, number> => {
  const weight = Math.floor(100 / Math.max(1, ids.length)) / 100;
  return Object.fromEntries(ids.map((id) => [id, weight]));
};

/** The combine request for the weighted runs, in list order. */
export const comboRequest = (
  runs: readonly BacktestRunSummary[],
  weights: Readonly<Record<string, number>>,
  deposit: number
): BacktestComboInput => ({
  deposit,
  slots: runs
    .filter((run) => weights[run.id] !== undefined)
    .map((run) => ({
      expectedRevision: run.strategyRevision,
      runId: run.id,
      weight: weights[run.id] as number,
    })),
});

/** Total weight of the request's slots. */
export const weightTotal = (input: BacktestComboInput): number =>
  input.slots.reduce((sum, slot) => sum + slot.weight, 0);

/** A plain reason the server would refuse the slots (too many runs or a weight outside 0..1), or null. */
export const slotLimitMessage = (input: BacktestComboInput): string | null => {
  if (input.slots.length > BACKTEST_COMBO_SLOTS_MAX)
    return `Pick at most ${BACKTEST_COMBO_SLOTS_MAX} runs.`;
  return input.slots.every((slot) => slot.weight >= 0 && slot.weight <= 1)
    ? null
    : "Each weight must be between 0 and 1.";
};

/** True when the request has 1 to BACKTEST_COMBO_SLOTS_MAX slots, weights in 0..1 adding to at most 100% and a valid deposit. */
export const canCombine = (input: BacktestComboInput): boolean =>
  input.slots.length > 0 &&
  slotLimitMessage(input) === null &&
  input.deposit >= 1 &&
  input.deposit <= DEPOSIT_MAX &&
  weightTotal(input) <= 1 + WEIGHT_TOLERANCE;

type LoadState =
  | Readonly<{ type: "loading" }>
  | Readonly<{ type: "forbidden" }>
  | Readonly<{ type: "error"; message: string }>
  | Readonly<{
      type: "ready";
      runs: readonly BacktestRunSummary[];
      /** The default run ids in list order, joined with commas. */
      defaultRuns: string;
    }>;

const NO_RUNS: readonly BacktestRunSummary[] = [];
const CACHE_LIMIT = 20;

const correlationCellTone = (
  value: number | null,
  isDiagonal: boolean
): string => {
  if (isDiagonal) return "bg-info-subtle/60 text-foreground";
  if (value === null) return "bg-muted/40 text-muted-foreground";
  if (value <= 0.25) return "bg-success-subtle/60 text-success-foreground";
  if (value <= 0.6) return "bg-warning-subtle/60 text-warning-foreground";
  return "bg-destructive-subtle/60 text-destructive";
};

const ComboReport = ({ combo }: Readonly<{ combo: BacktestCombo }>) => {
  const linePath = equityPath(combo.points, CHART_WIDTH, CHART_HEIGHT);
  const areaPath =
    linePath === ""
      ? ""
      : `${linePath} L${CHART_WIDTH},${CHART_HEIGHT} L0,${CHART_HEIGHT} Z`;
  return (
    <section aria-label="Combined portfolio" className="grid min-w-0 gap-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="font-semibold text-lg">Combined portfolio</h2>
        <Badge
          variant={combo.diversification.diversified ? "default" : "secondary"}
        >
          {combo.diversification.diversified
            ? "Diversified"
            : "Not diversified"}
        </Badge>
      </div>
      <dl className="grid grid-cols-2 gap-3 text-sm xl:grid-cols-4">
        {[
          ["Sharpe", ratio(combo.stats.sharpe, combo.stats.sharpeReason)],
          ["Max drawdown", percent(combo.stats.maxDrawdownPct)],
          ["Final equity", money.format(combo.finalEquity)],
          ["CAGR", percent(combo.stats.cagr, combo.stats.cagrReason)],
          ["Deposit", money.format(combo.deposit)],
          ["Net profit", money.format(combo.netProfit)],
          ["Cash (unallocated)", money.format(combo.cash)],
          ["Joint drawdown share", percent(combo.jointDrawdownShare)],
        ].map(([label, value]) => (
          <div
            className="rounded-lg border border-border bg-card p-3"
            key={label}
          >
            <dt className="text-muted-foreground text-xs">{label}</dt>
            <dd className="mt-1 font-mono font-semibold text-base tabular-nums">
              {value}
            </dd>
          </div>
        ))}
      </dl>
      <div className="rounded-xl border border-border bg-card p-4">
        <div className="mb-2 flex items-center justify-between text-xs">
          <span className="font-medium text-foreground">
            Combined Equity Curve
          </span>
          <span className="font-mono text-muted-foreground tabular-nums">
            {combo.points.length} pts
          </span>
        </div>
        <svg
          aria-label="Combined equity curve"
          className="h-auto w-full rounded-md border border-border/60 bg-background"
          role="img"
          viewBox={`0 0 ${CHART_WIDTH} ${CHART_HEIGHT}`}
        >
          {[0.25, 0.5, 0.75].map((fraction) => (
            <line
              key={fraction}
              stroke="var(--border)"
              strokeDasharray="4 4"
              strokeWidth={1}
              x1={0}
              x2={CHART_WIDTH}
              y1={CHART_HEIGHT * fraction}
              y2={CHART_HEIGHT * fraction}
            />
          ))}
          {areaPath === "" ? null : (
            <path d={areaPath} fill="var(--vx-gold)" fillOpacity={0.12} />
          )}
          <path
            d={linePath}
            fill="none"
            stroke="var(--vx-gold)"
            strokeWidth={2}
          />
        </svg>
        <p className="mt-3 text-muted-foreground text-xs">
          Diversification:{" "}
          <strong className="text-foreground">
            {combo.diversification.diversified
              ? "diversified"
              : "not diversified"}
          </strong>{" "}
          (combined max drawdown{" "}
          {percent(combo.diversification.combinedDrawdownPct)} against weighted
          slot max drawdown{" "}
          {percent(combo.diversification.weightedSlotDrawdownPct)}, volatility
          ratio{" "}
          {ratio(
            combo.diversification.ratio,
            combo.diversification.ratioReason
          )}
          )
        </p>
      </div>
      <div className="overflow-x-auto rounded-xl border border-border bg-card p-4">
        <Table className="w-full text-sm">
          <TableCaption className="mt-0 caption-top text-left font-medium text-foreground">
            Return correlation / drawdown overlap
          </TableCaption>
          <TableHeader>
            <TableRow>
              <TableHead scope="col">Slot</TableHead>
              {combo.slots.map((slot, index) => (
                <TableHead className="text-right" key={slot.runId} scope="col">
                  #{index + 1}
                </TableHead>
              ))}
            </TableRow>
          </TableHeader>
          <TableBody>
            {combo.slots.map((slot, row) => (
              <TableRow key={slot.runId}>
                <TableHead className="h-auto whitespace-normal" scope="row">
                  #{row + 1}
                </TableHead>
                {combo.slots.map((other, column) => {
                  const corrValue = (
                    combo.correlation[row] as (number | null)[]
                  )[column] as number | null;
                  return (
                    <TableCell
                      className={`whitespace-normal px-2 text-right font-mono text-xs tabular-nums ${correlationCellTone(corrValue, row === column)}`}
                      key={other.runId}
                    >
                      {ratio(
                        corrValue,
                        // The server reasons over the dates both runs cover.
                        combo.correlationReasons?.[row]?.[column] ?? undefined
                      )}{" "}
                      /{" "}
                      {percent(
                        (combo.drawdownOverlap[row] as number[])[
                          column
                        ] as number
                      )}
                    </TableCell>
                  );
                })}
              </TableRow>
            ))}
          </TableBody>
        </Table>
        <ComboAlignmentNote combo={combo} />
      </div>
      <ComboEdgeTable combo={combo} />
      <div className="overflow-x-auto rounded-xl border border-border bg-card p-4">
        <Table className="w-full text-sm">
          <TableCaption className="mt-0 caption-top text-left font-medium text-foreground">
            Slots
          </TableCaption>
          <TableHeader>
            <TableRow className="text-left">
              <TableHead scope="col">#</TableHead>
              <TableHead scope="col">Slot</TableHead>
              <TableHead className="text-right" scope="col">
                Weight
              </TableHead>
              <TableHead className="text-right" scope="col">
                P&amp;L
              </TableHead>
              <TableHead className="text-right" scope="col">
                Full Sharpe
              </TableHead>
              <TableHead className="text-right" scope="col">
                Recent Sharpe
              </TableHead>
              <TableHead className="text-right" scope="col">
                Full max DD
              </TableHead>
              <TableHead className="text-right" scope="col">
                Recent max DD
              </TableHead>
              <TableHead scope="col">Verdict</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {combo.slots.map((slot, index) => (
              <TableRow key={slot.runId}>
                <TableCell className="whitespace-normal font-mono tabular-nums">
                  {index + 1}
                </TableCell>
                <TableCell className="whitespace-normal">
                  {slot.label}
                  <span className="block text-muted-foreground text-xs">
                    Revision{" "}
                    {slot.strategyRevision === null
                      ? "none (no linked strategy)"
                      : slot.strategyRevision.slice(0, 12)}
                  </span>
                </TableCell>
                <TableCell className="whitespace-normal text-right font-mono tabular-nums">
                  {percent(slot.weight)}
                </TableCell>
                <TableCell className="whitespace-normal text-right font-mono tabular-nums">
                  {money.format(slot.pnl)}
                </TableCell>
                <TableCell className="whitespace-normal text-right font-mono tabular-nums">
                  {ratio(slot.full.sharpe, slot.full.sharpeReason)}
                </TableCell>
                <TableCell className="whitespace-normal text-right font-mono tabular-nums">
                  {ratio(slot.recent.sharpe, slot.recent.sharpeReason)}
                </TableCell>
                <TableCell className="whitespace-normal text-right font-mono tabular-nums">
                  {percent(slot.full.maxDrawdownPct)}
                </TableCell>
                <TableCell className="whitespace-normal text-right font-mono tabular-nums">
                  {percent(slot.recent.maxDrawdownPct)}
                </TableCell>
                <TableCell className="whitespace-normal">
                  <Badge variant="outline">{slot.verdict}</Badge>
                  <span className="mt-0.5 block text-muted-foreground text-xs">
                    {slot.verdictReason}
                  </span>
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </div>
    </section>
  );
};

export const PortfolioCombosWorkspace = ({
  gateway,
}: Readonly<{ gateway?: PortfolioCombosGateway }>) => {
  // One result cache per gateway: picking an earlier mix again shows it without a new request.
  const { api, cache } = useMemo(
    () => ({
      api: gateway ?? createBrowserPortfolioCombosGateway(),
      cache: createResultCache<BacktestCombo>(CACHE_LIMIT),
    }),
    [gateway]
  );
  const [state, setState] = useState<LoadState>({ type: "loading" });
  const [weights, setWeights] = useState<Readonly<Record<string, number>>>({});
  const [deposit, setDeposit] = useState(100_000);
  const [combo, setCombo] = useState<BacktestCombo | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const depositId = useId();

  useEffect(() => {
    let active = true;
    api.list().then(
      (loaded) => {
        if (!active) return;
        const finished = loaded.filter((run) => run.status === "succeeded");
        const defaults = new Set(defaultComboRunIds(finished));
        setState({
          defaultRuns: finished
            .filter((run) => defaults.has(run.id))
            .map((run) => run.id)
            .join(","),
          runs: finished,
          type: "ready",
        });
        setWeights(equalWeights(parseComboRuns(currentSearch(), finished)));
      },
      (error: unknown) => {
        if (!active) return;
        setState(
          isOperatorAccessDenied(error)
            ? { type: "forbidden" }
            : {
                message: describeMarketDataFailure(error).message,
                type: "error",
              }
        );
      }
    );
    return () => {
      active = false;
    };
  }, [api]);

  const runs = state.type === "ready" ? state.runs : NO_RUNS;
  const request = useMemo(
    () => comboRequest(runs, weights, deposit),
    [runs, weights, deposit]
  );
  const settled = useDebouncedValue(request, COMBO_DEBOUNCE_MS);
  const selectedRuns = request.slots.map((slot) => slot.runId).join(",");
  const defaultRuns = state.type === "ready" ? state.defaultRuns : null;

  useEffect(() => {
    if (defaultRuns === null) return;
    writeQuery({ runs: selectedRuns }, { runs: defaultRuns });
  }, [defaultRuns, selectedRuns]);

  // Every request takes a new ticket; an answer whose ticket is no longer the latest (a newer
  // automatic or manual combine, a cache hit, or a closed page) is cached but never shown.
  const latest = useRef(0);
  const send = useCallback(
    (input: BacktestComboInput) => {
      latest.current += 1;
      const ticket = latest.current;
      setBusy(true);
      setFailure(null);
      api.combine(input).then(
        (result) => {
          cache.set(cacheKey(input), result);
          if (latest.current !== ticket) return;
          setCombo(result);
          setBusy(false);
        },
        (error: unknown) => {
          if (latest.current !== ticket) return;
          if (isOperatorAccessDenied(error)) {
            setState({ type: "forbidden" });
            return;
          }
          setCombo(null);
          setFailure(describeMarketDataFailure(error).message);
          setBusy(false);
        }
      );
    },
    [api, cache]
  );

  // Combines the settled choice automatically: stored results only, never a new backtest.
  useEffect(() => {
    const hit = canCombine(settled) ? cache.get(cacheKey(settled)) : null;
    if (hit === undefined) send(settled);
    else {
      latest.current += 1;
      setFailure(null);
      setBusy(false);
      setCombo(hit);
    }
    return () => {
      latest.current += 1;
    };
  }, [cache, send, settled]);

  if (state.type === "loading")
    return (
      <p className="text-sm" role="status">
        Loading finished runs
      </p>
    );
  if (state.type === "forbidden")
    return <OperatorAccessRequired feature="instant-backtest" />;
  if (state.type === "error")
    return (
      <p className="text-destructive text-sm" role="alert">
        {state.message}
      </p>
    );

  const weightSum = weightTotal(request);
  const slotLimit = slotLimitMessage(request);
  const activeIds = request.slots.map((slot) => slot.runId);
  const overWeight = weightSum > 1 + WEIGHT_TOLERANCE;
  const strategyIds = strategyRunIds(runs);
  const strategiesLeftOut = strategyIds.length - BACKTEST_COMBO_SLOTS_MAX;
  return (
    <div className="grid gap-6">
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-border bg-card px-4 py-3">
        <div className="min-w-0">
          <p className="font-medium text-foreground text-sm">
            Strategy Sleeves ({activeIds.length} Active of {runs.length})
          </p>
          <p className="text-muted-foreground text-xs">
            Research only. A combination is a screening result; it does not
            authorize a trade.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <span
            className={`inline-flex min-h-9 items-center rounded-md border px-2.5 font-mono text-xs tabular-nums ${
              overWeight
                ? "border-destructive-border bg-destructive-subtle text-destructive"
                : "border-success-border bg-success-subtle text-success-foreground"
            }`}
          >
            Weights total {percent(weightSum)}
            {overWeight ? " (above 100%)" : ""}
          </span>
          <Button
            disabled={strategyIds.length === 0}
            onClick={() =>
              setWeights(
                equalWeights(strategyIds.slice(0, BACKTEST_COMBO_SLOTS_MAX))
              )
            }
            type="button"
            variant="outline"
          >
            Strategy runs
          </Button>
          <Button
            disabled={activeIds.length === 0}
            onClick={() => setWeights(equalWeights(activeIds))}
            type="button"
            variant="outline"
          >
            Equal Weight
          </Button>
          <Button
            disabled={busy || !canCombine(request)}
            onClick={() => send(request)}
            type="button"
          >
            Combine
          </Button>
        </div>
      </div>

      <div className="grid gap-6 xl:grid-cols-[minmax(0,1.05fr)_minmax(0,1fr)] xl:items-start">
        <section
          aria-label="Slots"
          className="grid min-w-0 gap-4 rounded-xl border border-border bg-card p-4"
        >
          <div className="flex flex-wrap items-end justify-between gap-3">
            <div>
              <h2 className="font-semibold text-base">Slots</h2>
              <p className="text-muted-foreground text-xs">
                The page starts with the newest finished runs, Core 7 futures
                first. Toggle sleeves or adjust weights to combine another mix.
                &quot;Strategy runs&quot; selects the newest run of each
                strategy.
                {strategiesLeftOut > 0
                  ? ` It leaves out the ${strategiesLeftOut} with the oldest runs (limit ${BACKTEST_COMBO_SLOTS_MAX}).`
                  : null}
              </p>
            </div>
            <div className="grid gap-1">
              <label className="font-medium text-xs" htmlFor={depositId}>
                Shared deposit
              </label>
              <Input
                className="w-36 text-right font-mono tabular-nums"
                id={depositId}
                min={1}
                onChange={(event) => setDeposit(Number(event.target.value))}
                type="number"
                value={deposit}
              />
            </div>
          </div>
          {slotLimit === null ? null : (
            <p className="text-destructive text-xs">{slotLimit}</p>
          )}
          {busy ? (
            <p className="text-muted-foreground text-xs" role="status">
              Combining runs
            </p>
          ) : null}
          {failure === null ? null : (
            <p className="text-destructive text-sm" role="alert">
              {failure}
            </p>
          )}
          {runs.length === 0 ? (
            <p className="text-muted-foreground text-sm">
              No finished backtest runs. Run backtests on the Backtest runs page
              first.
            </p>
          ) : (
            <ul
              className="max-h-[38rem] divide-y divide-border overflow-y-auto rounded-lg border border-border bg-background/50"
              data-click-private=""
            >
              {runs.map((run) => {
                const label = describeRun(run);
                const weight = weights[run.id];
                const isActive = weight !== undefined;
                return (
                  <li
                    className={`flex flex-wrap items-center gap-3 px-3 py-2 transition-colors ${
                      isActive ? "bg-primary-subtle/20" : ""
                    }`}
                    key={run.id}
                  >
                    <TerminalSwitch
                      ariaLabel={label}
                      checked={isActive}
                      onCheckedChange={(checked) =>
                        setWeights((current) => {
                          const next = { ...current };
                          if (checked) next[run.id] = 0.25;
                          else delete next[run.id];
                          return next;
                        })
                      }
                    />
                    <div className="min-w-0 flex-1">
                      <p className="truncate font-medium text-foreground text-sm">
                        {label}
                      </p>
                    </div>
                    {weight === undefined ? (
                      <span className="font-mono text-muted-foreground text-xs tabular-nums">
                        0%
                      </span>
                    ) : (
                      <div className="flex w-full items-center gap-2 sm:w-52">
                        <TerminalSlider
                          ariaLabel={`Weight slider for ${label}`}
                          className="min-w-0 flex-1"
                          max={1}
                          min={0}
                          onChange={(nextWeight) =>
                            setWeights((current) => ({
                              ...current,
                              [run.id]: nextWeight,
                            }))
                          }
                          step={0.01}
                          value={weight}
                        />
                        <Input
                          aria-label={`Weight for ${label}`}
                          className="w-20 text-right font-mono text-xs tabular-nums"
                          max={1}
                          min={0}
                          onChange={(event) =>
                            setWeights((current) => ({
                              ...current,
                              [run.id]: Number(event.target.value),
                            }))
                          }
                          step={0.01}
                          type="number"
                          value={weight}
                        />
                      </div>
                    )}
                  </li>
                );
              })}
            </ul>
          )}
        </section>
        {combo === null ? null : <ComboReport combo={combo} />}
      </div>
    </div>
  );
};
