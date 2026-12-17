"use client";

// Presentational panels for the four intraday market drivers on /day-trading:
// 1. Icebergs & Stops, 2. Options Flow & 0DTE Gamma, 3. Price-Change Algos & Tape Regime,
// 4. Program Buying/Selling & Breadth Waves. Semantic shadcn tokens only; outline Lucide icons.
import type {
  DayTradingAlgosTapePillar,
  DayTradingIcebergsPillar,
  DayTradingOptionsGammaPillar,
  DayTradingPillarStatus,
  DayTradingProgramBreadthPillar,
} from "@darkfactory/api";
import {
  Panel,
  StatusBadge,
  Table,
  TableBody,
  TableCaption,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@darkfactory/ui";
import {
  Activity,
  BarChart3,
  Cpu,
  Layers,
  type LucideIcon,
} from "lucide-react";
import type { ReactNode } from "react";

import {
  formatFreshnessLine,
  formatPercent,
  formatSignedPercent,
  formatTokenLabel,
  pillarStatusBadge,
  subfeedStatusBadge,
} from "../../../features/day-trading/view-model.ts";
import {
  formatCount,
  formatMoney,
  formatNyDateTime,
  formatNyTime,
  formatPrice,
  formatRatio,
  formatShare,
  formatSigned,
  formatSignedMoney,
  formatSignedRatio,
} from "../../../features/flow/format.ts";

interface MetricTileProps {
  readonly detail?: string | undefined;
  readonly label: string;
  readonly value: string;
}

const MetricTile = ({ detail, label, value }: MetricTileProps) => (
  <div className="rounded-md border border-border bg-muted/30 p-3">
    <p className="text-muted-foreground text-xs">{label}</p>
    <p className="mt-1 font-mono font-semibold text-base text-foreground tabular-nums">
      {value}
    </p>
    {detail === undefined ? null : (
      <p className="mt-0.5 text-muted-foreground text-xs">{detail}</p>
    )}
  </div>
);

interface PillarShellProps {
  readonly children: ReactNode;
  readonly freshnessText: string;
  readonly icon: LucideIcon;
  readonly id: string;
  readonly limitationNote: string;
  readonly number: string;
  readonly scopeLabel: string;
  readonly sourceLabel: string;
  readonly status: DayTradingPillarStatus;
  readonly title: string;
}

const PillarShell = ({
  children,
  freshnessText,
  icon: Icon,
  id,
  limitationNote,
  number,
  scopeLabel,
  sourceLabel,
  status,
  title,
}: PillarShellProps) => {
  const badge = pillarStatusBadge(status);
  return (
    <Panel
      actions={
        <div className="flex shrink-0 flex-wrap items-center gap-2">
          <span className="rounded border border-border bg-muted/50 px-2 py-0.5 font-mono text-muted-foreground text-xs">
            {scopeLabel}
          </span>
          <StatusBadge status={badge.tone}>{badge.label}</StatusBadge>
        </div>
      }
      contentClassName="flex flex-col gap-4"
      data-pillar={id}
      description={sourceLabel}
      title={
        <span className="inline-flex items-center gap-2">
          <Icon
            aria-hidden="true"
            className="size-4 shrink-0 text-muted-foreground"
          />
          <span className="font-mono text-muted-foreground text-xs">
            #{number}
          </span>
          <span>{title}</span>
        </span>
      }
    >
      <p className="font-mono text-muted-foreground text-xs">{freshnessText}</p>
      {children}
      <p className="mt-auto rounded-md border border-border bg-muted/20 p-2.5 text-muted-foreground text-xs leading-relaxed">
        {limitationNote}
      </p>
    </Panel>
  );
};

export const IcebergsStopsPanel = ({
  pillar,
}: {
  readonly pillar: DayTradingIcebergsPillar;
}) => (
  <PillarShell
    freshnessText={`L2 depth (${pillar.pairedFuture}): ${formatFreshnessLine(pillar.depthFreshness)}`}
    icon={Layers}
    id="icebergs-stops"
    limitationNote={pillar.limitationNote}
    number="1"
    scopeLabel={`${pillar.pairedFuture} L2`}
    sourceLabel={pillar.sourceLabel}
    status={pillar.status}
    title="Icebergs & Stops"
  >
    <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
      <MetricTile
        detail={`${pillar.exhaustedIcebergs.length} exhausted`}
        label="Active icebergs"
        value={String(pillar.activeIcebergs.length)}
      />
      <MetricTile
        label="Resting walls"
        value={String(pillar.topWalls.length)}
      />
      <MetricTile
        detail={
          pillar.book === null
            ? "No book sample"
            : `Bid ${formatCount(pillar.book.bidSize)} / Ask ${formatCount(pillar.book.askSize)}`
        }
        label="Book pressure"
        value={formatSignedRatio(pillar.book?.pressure ?? null, "no book")}
      />
      <MetricTile
        detail="Sweep / absorption"
        label="Tape events"
        value={String(pillar.recentEvents.length)}
      />
    </div>

    <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-border bg-muted/25 px-3 py-2 text-xs">
      <span className="font-medium text-foreground">Resting stop book</span>
      <StatusBadge status="info">Exchange hidden</StatusBadge>
      <span className="w-full text-muted-foreground">
        {pillar.stopBook.note}
      </span>
    </div>

    {pillar.activeIcebergs.length > 0 ? (
      <Table>
        <TableCaption className="sr-only">
          Active detected icebergs on {pillar.pairedFuture}
        </TableCaption>
        <TableHeader>
          <TableRow>
            <TableHead>Side</TableHead>
            <TableHead>Price</TableHead>
            <TableHead>Filled / Disp</TableHead>
            <TableHead>Refills</TableHead>
            <TableHead>Zone</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {pillar.activeIcebergs.slice(0, 6).map((iceberg) => (
            <TableRow
              key={`${iceberg.side}-${iceberg.price}-${iceberg.tickIndex}`}
            >
              <TableCell className="font-medium">
                {formatTokenLabel(iceberg.side)}
              </TableCell>
              <TableCell className="font-mono tabular-nums">
                {formatPrice(iceberg.price)}
              </TableCell>
              <TableCell className="font-mono tabular-nums">
                {formatCount(iceberg.filledVolume)} /{" "}
                {formatCount(iceberg.displayedSize)}
              </TableCell>
              <TableCell className="font-mono tabular-nums">
                {iceberg.refillCount}
              </TableCell>
              <TableCell>{formatTokenLabel(iceberg.zone)}</TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    ) : (
      <p className="text-muted-foreground text-sm">
        No active icebergs detected in the current {pillar.pairedFuture} window.
      </p>
    )}

    {pillar.topWalls.length > 0 ? (
      <Table>
        <TableCaption className="sr-only">
          Persistent resting liquidity walls on {pillar.pairedFuture}
        </TableCaption>
        <TableHeader>
          <TableRow>
            <TableHead>Wall side</TableHead>
            <TableHead>Price</TableHead>
            <TableHead>Size</TableHead>
            <TableHead>Persistence</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {pillar.topWalls.slice(0, 4).map((wall) => (
            <TableRow key={`${wall.side}-${wall.price}`}>
              <TableCell className="font-medium">
                {formatTokenLabel(wall.side)}
              </TableCell>
              <TableCell className="font-mono tabular-nums">
                {formatPrice(wall.price)}
              </TableCell>
              <TableCell className="font-mono tabular-nums">
                {formatCount(wall.size)}
              </TableCell>
              <TableCell className="font-mono tabular-nums">
                {formatPercent(wall.persistencePct)}
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    ) : null}

    {pillar.recentEvents.length > 0 ? (
      <Table>
        <TableCaption className="sr-only">
          Recent stop-sweep, absorption, and iceberg tape events
        </TableCaption>
        <TableHeader>
          <TableRow>
            <TableHead>Time</TableHead>
            <TableHead>Event</TableHead>
            <TableHead>Price</TableHead>
            <TableHead>Detail</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {pillar.recentEvents.slice(0, 5).map((event, idx) => (
            <TableRow key={`${event.at}-${event.kind}-${idx}`}>
              <TableCell className="font-mono text-xs tabular-nums">
                {formatNyTime(event.at)}
              </TableCell>
              <TableCell className="text-xs">
                {formatTokenLabel(event.kind)}
              </TableCell>
              <TableCell className="font-mono text-xs tabular-nums">
                {formatPrice(event.price, "no value")}
              </TableCell>
              <TableCell className="text-muted-foreground text-xs">
                {event.detail}
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    ) : null}
  </PillarShell>
);

const HedgingPressureBox = ({
  hedging,
}: {
  readonly hedging: DayTradingOptionsGammaPillar["hedgingPressure"];
}) => {
  const hedgeBadge = subfeedStatusBadge(hedging.status);
  return (
    <div className="rounded-md border border-border bg-muted/25 p-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="font-medium text-foreground text-xs">
          Dealer hedging pressure
        </span>
        <StatusBadge status={hedgeBadge.tone}>{hedgeBadge.label}</StatusBadge>
      </div>
      {hedging.status === "ok" ? (
        <div className="mt-2 grid grid-cols-2 gap-2 font-mono text-xs tabular-nums sm:grid-cols-4">
          <div>
            <span className="text-muted-foreground">Net: </span>
            {formatSignedMoney(hedging.netNotional ?? 0)}
          </div>
          <div>
            <span className="text-muted-foreground">Calls: </span>
            {formatSignedMoney(hedging.callNotional ?? 0)}
          </div>
          <div>
            <span className="text-muted-foreground">Puts: </span>
            {formatSignedMoney(hedging.putNotional ?? 0)}
          </div>
          <div>
            <span className="text-muted-foreground">Prints: </span>
            {formatCount(hedging.signedPrints)}
            {hedging.unreadGapRanges > 0
              ? ` (${hedging.unreadGapRanges} gap)`
              : ""}
          </div>
        </div>
      ) : (
        <p className="mt-1 text-muted-foreground text-xs">{hedging.reason}</p>
      )}
    </div>
  );
};

const EtfZeroDteBox = ({
  zeroDte,
}: {
  readonly zeroDte: DayTradingOptionsGammaPillar["etfZeroDte"];
}) => {
  if (zeroDte === null) {
    return (
      <p className="text-muted-foreground text-xs">
        ETF 0DTE market-context feed is not configured or has not pushed yet.
      </p>
    );
  }
  return (
    <div className="rounded-md border border-border bg-muted/25 p-3 text-xs">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="font-medium text-foreground">
          {zeroDte.ticker} ETF 0DTE context (ETF price scale)
        </span>
        <StatusBadge status={zeroDte.stale ? "warning" : "success"}>
          {zeroDte.stale ? "Stale" : "Current"}
        </StatusBadge>
      </div>
      {zeroDte.zeroDte === null ? (
        <p className="mt-1 text-muted-foreground">
          No 0DTE expiry breakdown reported for {zeroDte.ticker}.
        </p>
      ) : (
        <div className="mt-2 flex flex-wrap gap-x-5 gap-y-1 font-mono tabular-nums">
          <div className="whitespace-nowrap">
            <span className="text-muted-foreground">Expiry: </span>
            {zeroDte.zeroDte.expiry ?? "no value"}
          </div>
          <div className="whitespace-nowrap">
            <span className="text-muted-foreground">Flip: </span>
            {formatPrice(zeroDte.zeroDte.flip, "no value")}
          </div>
          <div className="whitespace-nowrap">
            <span className="text-muted-foreground">Call wall: </span>
            {formatPrice(zeroDte.zeroDte.callWall, "no value")}
          </div>
          <div className="whitespace-nowrap">
            <span className="text-muted-foreground">Put wall: </span>
            {formatPrice(zeroDte.zeroDte.putWall, "no value")}
          </div>
        </div>
      )}
      {zeroDte.fadeNote === null ? null : (
        <p className="mt-1.5 text-muted-foreground">{zeroDte.fadeNote}</p>
      )}
    </div>
  );
};

export const OptionsGammaPanel = ({
  pillar,
}: {
  readonly pillar: DayTradingOptionsGammaPillar;
}) => {
  const gex = pillar.gex;
  const opt = pillar.optionsFlow;
  return (
    <PillarShell
      freshnessText={`GEX: ${formatFreshnessLine(pillar.gexFreshness)} · Options: ${formatFreshnessLine(pillar.optionsFreshness)}`}
      icon={BarChart3}
      id="options-gamma"
      limitationNote={pillar.limitationNote}
      number="2"
      scopeLabel={pillar.optionsTicker}
      sourceLabel={pillar.sourceLabel}
      status={pillar.status}
      title="Options Flow & 0DTE Gamma"
    >
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        <MetricTile
          detail={
            gex === null ? "No GEX" : `IV ${formatTokenLabel(gex.ivRegime)}`
          }
          label="GEX regime"
          value={gex === null ? "no data" : formatTokenLabel(gex.regime)}
        />
        <MetricTile
          detail={gex === null ? undefined : `${gex.ticker} flip`}
          label="Gamma flip"
          value={formatPrice(gex?.levels.flip ?? null, "no value")}
        />
        <MetricTile
          detail={
            gex === null
              ? undefined
              : `Put wall ${formatPrice(gex.levels.putWall, "no value")}`
          }
          label="Call wall"
          value={formatPrice(gex?.levels.callWall ?? null, "no value")}
        />
        <MetricTile
          detail={
            opt === null
              ? undefined
              : `P/C ${formatRatio(opt.putCallPremiumRatio, "no value")}`
          }
          label="0DTE share"
          value={formatShare(
            opt?.zeroDtePremiumShare ?? gex?.zeroDteShare ?? null,
            "no value"
          )}
        />
      </div>

      {opt === null ? null : (
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
          <MetricTile
            label="Call premium"
            value={formatMoney(opt.callPremium)}
          />
          <MetricTile label="Put premium" value={formatMoney(opt.putPremium)} />
          <MetricTile
            detail={`${opt.sweeps} sweeps`}
            label="Sweep premium"
            value={formatMoney(opt.sweepPremium)}
          />
          <MetricTile
            detail={`${opt.blocks} blocks · ${opt.unusual} unusual`}
            label="Block premium"
            value={formatMoney(opt.blockPremium)}
          />
        </div>
      )}

      <HedgingPressureBox hedging={pillar.hedgingPressure} />
      <EtfZeroDteBox zeroDte={pillar.etfZeroDte} />
    </PillarShell>
  );
};

export const AlgosTapePanel = ({
  pillar,
}: {
  readonly pillar: DayTradingAlgosTapePillar;
}) => {
  const tapeBadge = subfeedStatusBadge(pillar.tapeSpeed.status);
  const of = pillar.orderFlow;
  const ctrl = pillar.control;

  return (
    <PillarShell
      freshnessText={`Tape (${pillar.pairedFuture}): ${formatFreshnessLine(pillar.tapeFreshness)}`}
      icon={Cpu}
      id="algos-tape"
      limitationNote={pillar.limitationNote}
      number="3"
      scopeLabel={`${pillar.pairedFuture} / ${pillar.orderFlowSymbol}`}
      sourceLabel={pillar.sourceLabel}
      status={pillar.status}
      title="Price-Change Algos & Tape Regime"
    >
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        <MetricTile
          detail={`${formatCount(pillar.tapeSpeed.coveredSeconds)}s covered`}
          label="Tape bursts"
          value={String(pillar.tapeSpeed.burstCount)}
        />
        <MetricTile
          detail={
            ctrl === null
              ? "No control sample"
              : `Fut ${formatTokenLabel(ctrl.futuresState)} · Opt ${formatTokenLabel(ctrl.optionsState)}`
          }
          label="Control agreement"
          value={
            ctrl === null ? "no data" : formatTokenLabel(ctrl.agreementState)
          }
        />
        <MetricTile
          detail={
            of === null
              ? undefined
              : `Delta ${formatSigned(of.delta)} (${pillar.orderFlowSymbol})`
          }
          label="Delta ratio"
          value={formatSignedRatio(of?.deltaRatio ?? null, "no value")}
        />
        <MetricTile
          detail={
            of === null ? undefined : `VWAP ${formatPrice(of.vwap, "no value")}`
          }
          label="vs VWAP"
          value={formatSignedPercent(
            of?.vwapDisplacementPct ?? null,
            "no value"
          )}
        />
      </div>

      {ctrl?.levels === null || ctrl === null ? null : (
        <div className="flex flex-wrap items-center gap-x-5 gap-y-1 rounded-md border border-border bg-muted/25 p-3 font-mono text-xs tabular-nums">
          <div className="whitespace-nowrap font-medium font-sans text-foreground">
            {ctrl.levels.ticker} session
          </div>
          <div className="whitespace-nowrap">
            <span className="text-muted-foreground">Open: </span>
            {formatPrice(ctrl.levels.sessionOpen, "no value")}
          </div>
          <div className="whitespace-nowrap">
            <span className="text-muted-foreground">High: </span>
            {formatPrice(ctrl.levels.sessionHigh, "no value")}
          </div>
          <div className="whitespace-nowrap">
            <span className="text-muted-foreground">Low: </span>
            {formatPrice(ctrl.levels.sessionLow, "no value")}
          </div>
          <div className="whitespace-nowrap">
            <span className="text-muted-foreground">Prior close: </span>
            {formatPrice(ctrl.levels.previousClose, "no value")}
          </div>
        </div>
      )}

      <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
        <span className="font-medium text-foreground">
          {pillar.pairedFuture} per-second tape bursts
          {pillar.tapeSpeed.contract === null
            ? ""
            : ` (${pillar.tapeSpeed.contract})`}
        </span>
        <StatusBadge status={tapeBadge.tone}>{tapeBadge.label}</StatusBadge>
      </div>

      {pillar.tapeSpeed.recentBursts.length > 0 ? (
        <Table>
          <TableCaption className="sr-only">
            Recent algorithmic velocity tape bursts on {pillar.pairedFuture}
          </TableCaption>
          <TableHeader>
            <TableRow>
              <TableHead>Start</TableHead>
              <TableHead>Dur</TableHead>
              <TableHead>Peak tps</TableHead>
              <TableHead>Multiple</TableHead>
              <TableHead>Contracts</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {pillar.tapeSpeed.recentBursts.slice(0, 5).map((burst) => (
              <TableRow key={burst.start}>
                <TableCell className="font-mono text-xs tabular-nums">
                  {formatNyTime(burst.start)}
                </TableCell>
                <TableCell className="font-mono text-xs tabular-nums">
                  {burst.seconds}s
                </TableCell>
                <TableCell className="font-mono text-xs tabular-nums">
                  {burst.peakTrades}
                </TableCell>
                <TableCell className="font-mono text-xs tabular-nums">
                  {burst.multiple === null
                    ? "no value"
                    : `${burst.multiple.toFixed(1)}x`}
                </TableCell>
                <TableCell className="font-mono text-xs tabular-nums">
                  {formatCount(burst.contracts)}
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      ) : (
        <p className="text-muted-foreground text-sm">
          No tape velocity bursts detected in this window.
        </p>
      )}

      {pillar.confluence === null ? null : (
        <div className="rounded-md border border-border bg-muted/25 px-3 py-2 text-xs">
          <span className="font-medium text-foreground">
            Short-term confluence:{" "}
          </span>
          <span className="text-muted-foreground">
            {pillar.confluence.label} ({pillar.confluence.bullish} bullish /{" "}
            {pillar.confluence.bearish} bearish of {pillar.confluence.known}{" "}
            known)
          </span>
        </div>
      )}
    </PillarShell>
  );
};

export const ProgramBreadthPanel = ({
  pillar,
}: {
  readonly pillar: DayTradingProgramBreadthPillar;
}) => {
  const b90 = pillar.breadth90;
  const b90Badge = subfeedStatusBadge(b90.status);
  const offBadge = subfeedStatusBadge(pillar.offExchange.status);
  const sec = pillar.sectorBreadth;
  const secBadge = subfeedStatusBadge(sec.status);

  return (
    <PillarShell
      freshnessText={
        pillar.asOf === null
          ? "No breadth timestamp stored"
          : `Breadth-90 updated: ${formatNyDateTime(pillar.asOf)}`
      }
      icon={Activity}
      id="program-breadth"
      limitationNote={pillar.limitationNote}
      number="4"
      scopeLabel="Market-wide"
      sourceLabel={pillar.sourceLabel}
      status={pillar.status}
      title="Program Buying & Breadth Waves"
    >
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        <MetricTile
          detail={
            b90.sessionDate === null
              ? undefined
              : `${b90.sessionDate}${b90.final === false ? " (intraday)" : ""}`
          }
          label="NYSE up-volume"
          value={formatPercent(b90.upPct, "no value")}
        />
        <MetricTile
          detail={
            b90.adv === null || b90.decl === null
              ? undefined
              : `${formatCount(b90.adv)} adv / ${formatCount(b90.decl)} decl`
          }
          label="Advancers"
          value={formatPercent(b90.advPct, "no value")}
        />
        <MetricTile
          detail={
            pillar.netDrift === null
              ? "No drift rows"
              : `${pillar.netDrift.ticker} call − put`
          }
          label="Index net drift"
          value={
            pillar.netDrift === null
              ? "no value"
              : formatSignedMoney(pillar.netDrift.callMinusPutUsd)
          }
        />
        <MetricTile
          detail={`${pillar.offExchange.symbol} · ${offBadge.label}`}
          label="Off-exchange share"
          value={formatShare(pillar.offExchange.share, "no value")}
        />
      </div>

      <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-border bg-muted/25 px-3 py-2 text-xs">
        <span className="font-medium text-foreground">
          Live NYSE $TICK / $ADD stream
        </span>
        <StatusBadge status="warning">Not connected</StatusBadge>
        <span className="w-full text-muted-foreground">
          {pillar.nyseTickFeed.note}
        </span>
      </div>

      <div className="grid gap-3 sm:grid-cols-2">
        <div className="rounded-md border border-border bg-muted/25 p-3 text-xs">
          <div className="flex items-center justify-between gap-2">
            <span className="font-medium text-foreground">
              Breadth-90 regime
            </span>
            <StatusBadge status={b90Badge.tone}>
              {b90.state ?? b90Badge.label}
            </StatusBadge>
          </div>
          {b90.recentEvents.length > 0 ? (
            <ul className="mt-2 space-y-1 text-muted-foreground">
              {b90.recentEvents.slice(0, 3).map((ev, idx) => (
                <li key={`${ev.date}-${ev.kind}-${idx}`}>
                  <span className="font-mono text-foreground">{ev.date}</span>{" "}
                  {ev.detail}
                </li>
              ))}
            </ul>
          ) : (
            <p className="mt-1.5 text-muted-foreground">
              No recent 90% thrust events recorded.
            </p>
          )}
        </div>

        <div className="rounded-md border border-border bg-muted/25 p-3 text-xs">
          <div className="flex items-center justify-between gap-2">
            <span className="font-medium text-foreground">
              GICS sector breadth (daily)
            </span>
            <StatusBadge status={secBadge.tone}>{secBadge.label}</StatusBadge>
          </div>
          {sec.status === "ok" ? (
            <div className="mt-2 space-y-1 text-muted-foreground">
              <p className="font-mono text-foreground tabular-nums">
                {sec.sectorsAboveHalf}/{sec.totalSectors} sectors ≥ 50% above
                20d MA ({formatPercent(sec.avgAbove20dPct, "no value")} avg)
              </p>
              {sec.leader === null || sec.laggard === null ? null : (
                <p>
                  Leader: <span className="font-mono">{sec.leader.symbol}</span>{" "}
                  ({sec.leader.pct}%) · Laggard:{" "}
                  <span className="font-mono">{sec.laggard.symbol}</span> (
                  {sec.laggard.pct}%)
                </p>
              )}
            </div>
          ) : (
            <p className="mt-1.5 text-muted-foreground">
              Daily GICS sector breadth is currently{" "}
              {secBadge.label.toLowerCase()}.
            </p>
          )}
        </div>
      </div>

      {pillar.offExchange.recentPrints.length > 0 ? (
        <Table>
          <TableCaption className="sr-only">
            Recent SPY off-exchange FINRA TRF prints
          </TableCaption>
          <TableHeader>
            <TableRow>
              <TableHead>Time</TableHead>
              <TableHead>Price</TableHead>
              <TableHead>Size</TableHead>
              <TableHead>Detail</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {pillar.offExchange.recentPrints.slice(0, 4).map((print, idx) => (
              <TableRow key={`${print.at}-${idx}`}>
                <TableCell className="font-mono text-xs tabular-nums">
                  {formatNyTime(print.at)}
                </TableCell>
                <TableCell className="font-mono text-xs tabular-nums">
                  {formatPrice(print.price, "no value")}
                </TableCell>
                <TableCell className="font-mono text-xs tabular-nums">
                  {formatCount(print.size, "no value")}
                </TableCell>
                <TableCell className="text-muted-foreground text-xs">
                  {print.detail}
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      ) : null}
    </PillarShell>
  );
};
