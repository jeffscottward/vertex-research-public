"use client";

import {
  type ExposureSection,
  type FlowSection,
  type GexContext,
  type GreekHeatmapMetric,
  IV_SKEW_TARGET_DELTAS,
  OPTIONS_FLOW_HOURS,
  type OptionsAnalyticsOutput,
  type VolatilitySection,
} from "@darkfactory/api";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@darkfactory/ui";
import {
  type ReactNode,
  useCallback,
  useEffect,
  useId,
  useRef,
  useState,
} from "react";

import { fromOptionsAnalyticsFlow } from "../../features/viz/unusual-activity-model.ts";
import { centerMarkedRow } from "./center-marked-row.ts";
import { GexContextStrip } from "./gex-context-strip.tsx";
import { GexSpotCurve } from "./gex-spot-curve.tsx";
import { GexStrikeProfilePanel } from "./gex-strike-profile-panel.tsx";
import { GreekHeatmapPanel } from "./greek-heatmap-panel.tsx";
import { IvSkewChart } from "./iv-skew-chart.tsx";
import { describeMarketDataFailure } from "./market-data-client.ts";
import {
  createBrowserOptionsAnalyticsGateway,
  type OptionsAnalyticsGateway,
} from "./options-analytics-client.ts";
import { ProviderFailureAlert } from "./provider-failure-alert.tsx";
import { StrikeProfilesPanel } from "./strike-profiles-panel.tsx";
import { TerminalSelect } from "./terminal-controls.tsx";
import { UnusualActivityScreener } from "./unusual-activity-screener.tsx";
import type { OptionsAnalyticsReport } from "./use-gamma-levels.ts";
import { StockWallDrift } from "./wall-drift-badge.tsx";

// Per-symbol options research panel on /charts and the stock page: IV term structure, skew
// and surface, estimated GEX with OI walls and its context strip, strike profiles (OI, flow
// volume, net premium and max pain by strike) and recent option flow (QuantData). Read-only.

// Each null value names its own cause (status language rule 2); the title repeats it in full.
const NO_IV = "no IV";
const NO_IV_TITLE = "QuantData sent no IV for this point";
const NO_CONTRACT = "no contract";
const NO_CONTRACT_TITLE = "No contract at this delta for this expiry";
const FLAGGED = "flagged";
const FLAGGED_TITLE =
  "Left out: the IV here breaks an arbitrage limit, and no other contract is free for this cell";
const NOT_COMPUTED = "not computed";
const NO_GEX_TITLE = "GEX needs option-chain IV and a spot price";
const headCell = "py-1 pr-3 font-normal";
// TableHead sets text-foreground on the cell, so column headers restate the muted colour.
const columnHeadCell = `${headCell} text-muted-foreground`;
const numCell = "py-1 pr-3 text-right font-mono";
const MAX_SKEW_EXPIRIES = 6;
const MAX_FLOW_ROWS = 25;

type State =
  | Readonly<{ type: "loading" }>
  // `symbol` is the symbol that was asked for; the prop can already name the next one.
  | Readonly<{ type: "ready"; data: OptionsAnalyticsOutput; symbol: string }>
  | Readonly<{ type: "error"; code: string; message: string }>;

const pct = (value: number | null): string =>
  value === null ? NO_IV : `${(value * 100).toFixed(1)}%`;

const ivTitle = (value: number | null): string | undefined =>
  value === null ? NO_IV_TITLE : undefined;

const gexTitle = (value: number | null): string | undefined =>
  value === null ? NO_GEX_TITLE : undefined;

/**
 * A GEX level that is null: no GEX at all, no front ATM IV (the server then computes no
 * level and no daily move), or no strike of the sign the level needs.
 */
const levelText = (
  level: number | null,
  totalGex: number | null,
  dailyMove: number | null,
  missing: string
): string => {
  if (level !== null) return level.toFixed(2);
  return totalGex === null || dailyMove === null ? NOT_COMPUTED : missing;
};

const spotCurveNoDataReason = (
  spot: number | null,
  strikeCount: number,
  gexExpiry: string | null,
  dailyMove: number | null
): string => {
  if (spot === null || spot <= 0)
    return "Not computed: spot price was not received from QuantData.";
  if (strikeCount === 0)
    return "Not computed: no strike open interest was received from QuantData.";
  if (gexExpiry === null)
    return "Not computed: no option chain rows received from QuantData.";
  if (dailyMove === null)
    return "Not computed: no front ATM IV in the QuantData option chain.";
  return "Not computed: GEX spot sweep could not be estimated from this snapshot.";
};

const money = (value: number | null): string => {
  if (value === null) return NOT_COMPUTED;
  const abs = Math.abs(value);
  const sign = value < 0 ? "-" : "";
  if (abs >= 1e9) return `${sign}$${(abs / 1e9).toFixed(2)}B`;
  if (abs >= 1e6) return `${sign}$${(abs / 1e6).toFixed(2)}M`;
  if (abs >= 1e3) return `${sign}$${(abs / 1e3).toFixed(1)}K`;
  return `${sign}$${abs.toFixed(0)}`;
};

// Skew points carry the provider's rounded delta; show each under its nearest target column.
const SectionShell = ({
  id,
  title,
  status,
  message,
  children,
}: {
  readonly id: string;
  readonly title: string;
  readonly status: string;
  readonly message: string | null;
  readonly children?: ReactNode;
}) => {
  const unavailable = status === "unavailable" && message !== null;
  return (
    <section
      aria-labelledby={id}
      className="space-y-2 rounded-md border border-border p-4"
      data-section-status={status}
    >
      <h3 className="font-medium text-sm" id={id}>
        {title}
      </h3>
      {message === null ? null : unavailable ? (
        <ProviderFailureAlert message={message} />
      ) : (
        <p className="text-muted-foreground text-xs" role="status">
          {message}
        </p>
      )}
      {status === "ok" ? children : null}
    </section>
  );
};

const ARBITRAGE_LIMIT_TEXT = {
  butterfly: "butterfly (price does not fit the neighbour strikes)",
  calendar: "calendar (total variance falls to the later expiry)",
} as const;

// Which contracts the IV views leave out, and why.
const ArbitrageCheck = ({
  arbitrage,
}: {
  readonly arbitrage: VolatilitySection["arbitrage"];
}) => {
  const { checked, flagged, flaggedCount } = arbitrage;
  if (checked === 0)
    return (
      <p className="text-muted-foreground text-xs" data-iv-arbitrage="not-run">
        Arbitrage check not run: it needs a spot price and two or more contracts
        to compare, with IV and an expiry after today.
      </p>
    );
  if (flaggedCount === 0)
    return (
      <p className="text-muted-foreground text-xs" data-iv-arbitrage="clean">
        Arbitrage check: none of {checked} compared contracts breaks a butterfly
        or calendar limit.
      </p>
    );
  return (
    <details className="text-xs" data-iv-arbitrage="flagged">
      <summary className="flex min-h-11 cursor-pointer items-center text-warning-foreground">
        Arbitrage check: {flaggedCount} of {checked} compared contracts flagged
        and left out of the IV views. Details
      </summary>
      <div className="overflow-x-auto">
        <Table className="w-full whitespace-nowrap text-xs">
          <TableHeader>
            <TableRow className="border-border border-b text-left text-muted-foreground">
              <TableHead className={columnHeadCell} scope="col">
                Contract
              </TableHead>
              <TableHead
                className={`${headCell} text-right text-muted-foreground`}
                scope="col"
              >
                IV
              </TableHead>
              <TableHead
                className={`${headCell} text-right text-muted-foreground`}
                scope="col"
              >
                Beyond limit ($ per share)
              </TableHead>
              <TableHead className={columnHeadCell} scope="col">
                Limit
              </TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {flagged.map((row) => (
              <TableRow
                className="border-border border-b"
                key={`${row.expiry} ${row.right} ${row.strike}`}
              >
                <TableCell className="py-1 pr-3 font-mono">
                  {row.expiry} {row.strike} {row.right}
                </TableCell>
                <TableCell className={numCell}>{pct(row.iv)}</TableCell>
                <TableCell className={numCell}>
                  {row.excess.toFixed(2)}
                </TableCell>
                <TableCell className="py-1">
                  {ARBITRAGE_LIMIT_TEXT[row.limit]}
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </div>
      {flaggedCount > flagged.length ? (
        <p className="text-muted-foreground">
          The {flagged.length} largest breaks are listed.
        </p>
      ) : null}
    </details>
  );
};

const Volatility = ({ section }: { readonly section: VolatilitySection }) => {
  const id = useId();
  const { arbitrage } = section;
  const expiries = [
    ...new Set(
      [...section.skew, ...arbitrage.hiddenSkew].map((point) => point.expiry)
    ),
  ]
    .sort()
    .slice(0, MAX_SKEW_EXPIRIES);
  // Expiries whose ATM contract was flagged keep their row.
  const termRows = [
    ...section.termStructure,
    ...arbitrage.hiddenTerm.map((row) => ({ ...row, atmIv: null })),
  ].sort((a, b) => a.expiry.localeCompare(b.expiry));
  const maxIv = Math.max(
    ...section.termStructure.map((point) => point.atmIv),
    0.0001
  );
  const surfaceMax = Math.max(
    ...section.surface.rows.flatMap((row) =>
      row.ivs.filter((iv): iv is number => iv !== null)
    ),
    0.0001
  );
  return (
    <SectionShell
      id={id}
      message={section.message}
      status={section.status}
      title="Implied volatility"
    >
      <ArbitrageCheck arbitrage={arbitrage} />
      <div className="grid gap-4 lg:grid-cols-2">
        <div className="min-w-0 space-y-1">
          <h4 className="text-muted-foreground text-xs">
            ATM IV term structure
          </h4>
          <div className="overflow-x-auto">
            <Table
              className="w-full whitespace-nowrap text-xs"
              data-term-structure
            >
              <TableHeader>
                <TableRow className="border-border border-b text-left text-muted-foreground">
                  <TableHead className={columnHeadCell} scope="col">
                    Expiry
                  </TableHead>
                  <TableHead
                    className={`${headCell} text-right text-muted-foreground`}
                    scope="col"
                  >
                    DTE
                  </TableHead>
                  <TableHead
                    className={`${headCell} text-right text-muted-foreground`}
                    scope="col"
                  >
                    ATM IV
                  </TableHead>
                  <TableHead className={columnHeadCell} scope="col">
                    <span className="sr-only">Level</span>
                  </TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {termRows.map((point) => (
                  <TableRow
                    className="border-border border-b"
                    key={point.expiry}
                  >
                    <TableCell className="py-1 pr-3 font-mono">
                      {point.expiry}
                    </TableCell>
                    <TableCell className={numCell}>{point.dte}</TableCell>
                    <TableCell
                      className={numCell}
                      title={point.atmIv === null ? FLAGGED_TITLE : undefined}
                    >
                      {point.atmIv === null ? FLAGGED : pct(point.atmIv)}
                    </TableCell>
                    <TableCell className="w-1/3 py-1">
                      {point.atmIv === null ? null : (
                        <div
                          aria-hidden="true"
                          className="h-2 rounded-sm bg-primary/60"
                          style={{ width: `${(point.atmIv / maxIv) * 100}%` }}
                        />
                      )}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
        </div>
        <div className="min-w-0 space-y-3">
          <IvSkewChart
            screened={arbitrage.flaggedCount > 0}
            skew={section.skew}
            termStructure={section.termStructure}
          />
          <div className="min-w-0 space-y-1">
            <h4 className="text-muted-foreground text-xs">
              Skew (IV by delta; puts negative)
            </h4>
            <div className="overflow-x-auto">
              <Table className="w-full whitespace-nowrap text-xs" data-skew>
                <TableHeader>
                  <TableRow className="border-border border-b text-left text-muted-foreground">
                    <TableHead className={columnHeadCell} scope="col">
                      Expiry
                    </TableHead>
                    {IV_SKEW_TARGET_DELTAS.map((delta) => (
                      <TableHead
                        className={`${headCell} text-right text-muted-foreground`}
                        key={delta}
                        scope="col"
                      >
                        {delta > 0 ? `+${delta}` : delta}Δ
                      </TableHead>
                    ))}
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {expiries.map((expiry) => (
                    <TableRow className="border-border border-b" key={expiry}>
                      <TableCell className="py-1 pr-3 font-mono">
                        {expiry}
                      </TableCell>
                      {IV_SKEW_TARGET_DELTAS.map((target) => {
                        const point = section.skew.find(
                          (row) =>
                            row.expiry === expiry && row.target === target
                        );
                        const hidden = arbitrage.hiddenSkew.some(
                          (cell) =>
                            cell.expiry === expiry && cell.target === target
                        );
                        // The chosen contract may sit up to 18 delta points from the column.
                        return (
                          <TableCell
                            className={numCell}
                            key={target}
                            title={
                              point === undefined
                                ? hidden
                                  ? FLAGGED_TITLE
                                  : NO_CONTRACT_TITLE
                                : `Contract delta ${point.delta}`
                            }
                          >
                            {point === undefined
                              ? hidden
                                ? FLAGGED
                                : NO_CONTRACT
                              : pct(point.iv)}
                          </TableCell>
                        );
                      })}
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </div>
          </div>
        </div>
      </div>
      <div className="space-y-1">
        <h4 className="text-muted-foreground text-xs">
          IV surface (out-of-the-money IV by strike / spot)
        </h4>
        <div className="overflow-x-auto">
          <Table className="w-full whitespace-nowrap text-xs" data-iv-surface>
            <TableHeader>
              <TableRow className="border-border border-b text-left text-muted-foreground">
                <TableHead className={columnHeadCell} scope="col">
                  Expiry (DTE)
                </TableHead>
                {section.surface.moneyness.map((m) => (
                  <TableHead
                    className={`${headCell} text-right text-muted-foreground`}
                    key={m}
                    scope="col"
                  >
                    {(m * 100).toFixed(0)}%
                  </TableHead>
                ))}
              </TableRow>
            </TableHeader>
            <TableBody>
              {section.surface.rows.map((row) => (
                <TableRow className="border-border border-b" key={row.expiry}>
                  <TableCell className="py-1 pr-3 font-mono">
                    {row.expiry} ({row.dte})
                  </TableCell>
                  {row.ivs.map((iv, index) => {
                    const hidden = arbitrage.hiddenSurface.some(
                      (cell) =>
                        cell.expiry === row.expiry &&
                        cell.moneyness === section.surface.moneyness[index]
                    );
                    return (
                      <TableCell
                        className={numCell}
                        key={index}
                        style={
                          iv === null
                            ? undefined
                            : {
                                backgroundColor: `color-mix(in oklab, var(--primary) ${Math.round((iv / surfaceMax) * 45)}%, transparent)`,
                              }
                        }
                        title={hidden ? FLAGGED_TITLE : ivTitle(iv)}
                      >
                        {hidden ? FLAGGED : pct(iv)}
                      </TableCell>
                    );
                  })}
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      </div>
    </SectionShell>
  );
};

const Exposure = ({
  section,
  spot,
  context,
}: {
  readonly section: ExposureSection;
  readonly spot: number | null;
  readonly context: GexContext;
}) => {
  const id = useId();
  const scroller = useRef<HTMLDivElement>(null);
  const maxAbs = Math.max(
    ...section.strikes.map((row) => Math.abs(row.gex ?? 0)),
    1
  );
  const nearest =
    spot === null
      ? null
      : section.strikes.reduce<number | null>(
          (best, row) =>
            best === null || Math.abs(row.strike - spot) < Math.abs(best - spot)
              ? row.strike
              : best,
          null
        );
  // Center the strike nearest spot inside the scroll box without moving the page.
  useEffect(() => {
    centerMarkedRow(scroller.current, "[data-spot-row]");
  }, [section]);
  return (
    <SectionShell
      id={id}
      message={section.message}
      status={section.status}
      title="Gamma exposure and open interest"
    >
      <GexContextStrip context={context} />
      <dl className="grid grid-cols-2 gap-2 text-xs sm:grid-cols-3">
        <div>
          <dt className="text-muted-foreground">
            Estimated net GEX (per 1% move)
          </dt>
          <dd
            className="font-mono"
            data-total-gex
            title={gexTitle(section.totalGex)}
          >
            {money(section.totalGex)}
          </dd>
        </div>
        <div>
          <dt className="text-muted-foreground">Max pain (aggregate OI)</dt>
          <dd className="font-mono">{section.maxPain ?? "no open interest"}</dd>
        </div>
        <div>
          <dt className="text-muted-foreground">Gamma IV expiry</dt>
          <dd className="font-mono">{section.gexExpiry ?? "no IV expiry"}</dd>
        </div>
        {(
          [
            ["Gamma flip (est.)", context.levels.flip, "no zero crossing"],
            [
              "Call wall (largest +GEX)",
              context.levels.callWall,
              "no positive GEX",
            ],
            [
              "Put wall (largest -GEX)",
              context.levels.putWall,
              "no negative GEX",
            ],
            [
              "King node (largest |GEX|)",
              context.levels.kingNode,
              "no non-zero GEX",
            ],
          ] as const
        ).map(([label, level, missing]) => (
          <div key={label}>
            <dt className="text-muted-foreground">{label}</dt>
            <dd className="font-mono" data-gex-level={label}>
              {levelText(
                level,
                section.totalGex,
                context.levels.dailyMove,
                missing
              )}
            </dd>
          </div>
        ))}
      </dl>
      <GexStrikeProfilePanel context={context} section={section} spot={spot} />
      <GexSpotCurve
        flip={context.levels.flip}
        noDataReason={spotCurveNoDataReason(
          spot,
          section.strikes.length,
          section.gexExpiry,
          context.levels.dailyMove
        )}
        profile={context.profile}
        spot={spot}
      />
      <div className="max-h-96 overflow-auto" ref={scroller}>
        <Table
          className="w-full whitespace-nowrap text-xs"
          containerClassName="overflow-visible"
          data-gex-table
        >
          <TableHeader className="sticky top-0 bg-background">
            <TableRow className="border-border border-b text-left text-muted-foreground">
              <TableHead
                className={`${headCell} text-right text-muted-foreground`}
                scope="col"
              >
                Strike
              </TableHead>
              <TableHead
                className={`${headCell} text-right text-muted-foreground`}
                scope="col"
              >
                Call OI
              </TableHead>
              <TableHead
                className={`${headCell} text-right text-muted-foreground`}
                scope="col"
              >
                Put OI
              </TableHead>
              <TableHead
                className={`${headCell} text-right text-muted-foreground`}
                scope="col"
              >
                Est. GEX
              </TableHead>
              <TableHead className={columnHeadCell} scope="col">
                <span className="sr-only">GEX bar</span>
              </TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {/* Highest strike at the top, like the strike profiles and a price axis. */}
            {[...section.strikes].reverse().map((row) => (
              <TableRow
                className={`border-border border-b ${row.strike === nearest ? "bg-muted" : ""}`}
                data-spot-row={row.strike === nearest ? "" : undefined}
                key={row.strike}
              >
                <TableCell className={numCell}>{row.strike}</TableCell>
                <TableCell className={numCell}>
                  {row.callOpenInterest.toLocaleString("en-US")}
                </TableCell>
                <TableCell className={numCell}>
                  {row.putOpenInterest.toLocaleString("en-US")}
                </TableCell>
                <TableCell className={numCell} title={gexTitle(row.gex)}>
                  {money(row.gex)}
                </TableCell>
                <TableCell className="w-1/4 min-w-20 py-1">
                  <div
                    aria-hidden="true"
                    className={`h-2 rounded-sm ${(row.gex ?? 0) < 0 ? "bg-destructive/70" : "bg-primary/70"}`}
                    style={{
                      width: `${(Math.abs(row.gex ?? 0) / maxAbs) * 100}%`,
                    }}
                  />
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </div>
    </SectionShell>
  );
};

const Flow = ({
  section,
  symbol,
}: {
  readonly section: FlowSection;
  readonly symbol: string;
}) => {
  const id = useId();
  const unusualRows = fromOptionsAnalyticsFlow(symbol, section.events);
  return (
    <SectionShell
      id={id}
      message={section.message}
      status={section.status}
      title={`Option flow (last ${section.hours} h)`}
    >
      <UnusualActivityScreener
        emptyMessage={`No unusual ${symbol} option contracts in the last ${section.hours} h.`}
        rows={unusualRows}
        subtitle={`${symbol} contracts flagged unusual or Vol > OI (last ${section.hours} h)`}
      />
      <dl className="grid grid-cols-3 gap-2 text-xs">
        <div>
          <dt className="text-muted-foreground">Call premium</dt>
          <dd className="font-mono">{money(section.callPremium)}</dd>
        </div>
        <div>
          <dt className="text-muted-foreground">Put premium</dt>
          <dd className="font-mono">{money(section.putPremium)}</dd>
        </div>
        <div>
          <dt className="text-muted-foreground">Net (call − put)</dt>
          <dd className="font-mono" data-net-premium>
            {money(section.callPremium - section.putPremium)}
          </dd>
        </div>
      </dl>
      <div className="max-h-96 overflow-auto">
        <Table
          className="w-full whitespace-nowrap text-xs"
          containerClassName="overflow-visible"
          data-flow-table
        >
          <TableHeader className="sticky top-0 bg-background">
            <TableRow className="border-border border-b text-left text-muted-foreground">
              <TableHead className={columnHeadCell} scope="col">
                Time (UTC)
              </TableHead>
              <TableHead className={columnHeadCell} scope="col">
                Contract
              </TableHead>
              <TableHead
                className={`${headCell} text-right text-muted-foreground`}
                scope="col"
              >
                Premium
              </TableHead>
              <TableHead
                className={`${headCell} text-right text-muted-foreground`}
                scope="col"
              >
                Size
              </TableHead>
              <TableHead className={columnHeadCell} scope="col">
                Type
              </TableHead>
              <TableHead className={columnHeadCell} scope="col">
                Sentiment
              </TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {section.events.slice(0, MAX_FLOW_ROWS).map((event, index) => (
              <TableRow className="border-border border-b" key={index}>
                <TableCell className="py-1 pr-3 font-mono">
                  {event.time.slice(5, 16).replace("T", " ")}
                </TableCell>
                <TableCell className="py-1 pr-3 font-mono">
                  {event.contract}
                  {event.unusual ? " · unusual" : ""}
                </TableCell>
                <TableCell className={numCell}>
                  {money(event.premium)}
                </TableCell>
                <TableCell className={numCell}>{event.size}</TableCell>
                <TableCell className="py-1 pr-3">
                  {event.flowType ?? "type not sent"}
                </TableCell>
                <TableCell className="py-1 pr-3">{event.sentiment}</TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </div>
    </SectionShell>
  );
};

export interface OptionsAnalyticsPanelProps {
  readonly gateway?: OptionsAnalyticsGateway | undefined;
  readonly onReport?: (report: OptionsAnalyticsReport) => void;
  readonly symbol: string;
  /** Show the wall x drift read (operators only; net drift is operator-only data). */
  readonly wallDrift?: boolean;
}

export const OptionsAnalyticsPanel = ({
  symbol,
  gateway: supplied,
  onReport,
  wallDrift = false,
}: OptionsAnalyticsPanelProps) => {
  const headingId = useId();
  const selectId = useId();
  const [gateway] = useState(
    () => supplied ?? createBrowserOptionsAnalyticsGateway()
  );
  const [hours, setHours] = useState<number>(24);
  // Kept here because the heatmap is mounted again after each reload of the snapshot.
  const [heatmapTab, setHeatmapTab] = useState<GreekHeatmapMetric>("gex");
  const [state, setState] = useState<State>({ type: "loading" });
  const generation = useRef(0);
  const latestOnReport = useRef(onReport);
  latestOnReport.current = onReport;

  const load = useCallback(async () => {
    const mine = ++generation.current;
    setState({ type: "loading" });
    latestOnReport.current?.({ symbol, type: "loading" });
    try {
      const data = await gateway.snapshot({ flowHours: hours, symbol });
      if (mine === generation.current) {
        setState({ data, symbol, type: "ready" });
        latestOnReport.current?.({ data, symbol, type: "ready" });
      }
    } catch (error) {
      if (mine === generation.current) {
        const failure = describeMarketDataFailure(error);
        setState({ type: "error", ...failure });
        latestOnReport.current?.({
          message: failure.message,
          symbol,
          type: "error",
        });
      }
    }
  }, [gateway, hours, symbol]);
  useEffect(() => {
    void load();
    // A late answer after unmount or a symbol/window change must not set state.
    return () => {
      generation.current += 1;
    };
  }, [load]);

  return (
    <section
      aria-labelledby={headingId}
      className="space-y-4"
      data-options-analytics={symbol}
    >
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h2 className="font-medium text-base" id={headingId}>
            Options analytics · {symbol}
          </h2>
          <p className="text-muted-foreground text-xs">
            QuantData · research only
            {state.type === "ready"
              ? ` · ${state.data.spot === null ? "spot not received from QuantData" : `spot ${state.data.spot}`} · received ${state.data.receivedAt.slice(11, 19)} UTC`
              : ""}
          </p>
        </div>
        <div className="flex items-end gap-2">
          <div className="space-y-1 text-xs">
            <label className="block text-muted-foreground" htmlFor={selectId}>
              Flow window
            </label>
            <TerminalSelect
              ariaLabel="Flow window"
              className="min-w-24"
              id={selectId}
              onChange={(value) => setHours(Number(value))}
              options={OPTIONS_FLOW_HOURS.map((option) => ({
                label: `${option} h`,
                value: String(option),
              }))}
              value={String(hours)}
            />
          </div>
          <button
            className="h-11 rounded-md border border-border px-4 text-sm disabled:opacity-60"
            disabled={state.type === "loading"}
            onClick={() => void load()}
            type="button"
          >
            Refresh
          </button>
        </div>
      </div>
      <StockWallDrift
        analytics={
          state.type === "loading"
            ? { detail: "options analytics is loading", kind: "missing" }
            : state.type === "error"
              ? {
                  detail: `options analytics failed: ${state.code}`,
                  kind: "missing",
                }
              : state.data.rateLimited
                ? {
                    detail: `QuantData rate limit; retry in about ${state.data.retryAfterSeconds ?? 60} s`,
                    kind: "missing",
                  }
                : { analytics: state.data, kind: "ready" }
        }
        enabled={wallDrift}
        loadControl={gateway.flowControl}
        symbol={symbol}
      />
      {state.type === "loading" ? (
        <p aria-busy="true" className="text-muted-foreground text-sm">
          Loading options analytics…
        </p>
      ) : state.type === "error" ? (
        <div
          className="space-y-1 rounded-md border border-border p-4"
          data-error-code={state.code}
          role="alert"
        >
          <p className="font-mono text-sm">{state.code}</p>
          <p className="text-sm">{state.message}</p>
        </div>
      ) : (
        <>
          {state.data.rateLimited ? (
            <p className="text-xs" role="status">
              QuantData rate limit reached; retry in about{" "}
              {state.data.retryAfterSeconds ?? 60} s.
            </p>
          ) : null}
          <Volatility section={state.data.volatility} />
          <Exposure
            context={state.data.context}
            section={state.data.exposure}
            spot={state.data.spot}
          />
          {/* Mounted only after the snapshot of this symbol answered, so its term-structure
              request is a cache hit. On a symbol change the old snapshot is still on screen
              for one render; the heatmap must not ask for the new symbol then. */}
          {state.symbol === symbol ? (
            <GreekHeatmapPanel
              gateway={gateway}
              initialTab={heatmapTab}
              onTabChange={setHeatmapTab}
              symbol={symbol}
            />
          ) : null}
          <StrikeProfilesPanel snapshot={state.data} />
          <Flow section={state.data.flow} symbol={state.data.symbol} />
          <details className="text-muted-foreground text-xs">
            <summary className="min-h-11 cursor-pointer py-3">
              Data limits
            </summary>
            <ul className="list-disc space-y-1 pl-5">
              {state.data.notes.map((note) => (
                <li key={note}>{note}</li>
              ))}
            </ul>
          </details>
        </>
      )}
    </section>
  );
};
