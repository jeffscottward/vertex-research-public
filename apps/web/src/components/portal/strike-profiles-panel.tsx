"use client";

import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@darkfactory/ui";
import { type ReactNode, useEffect, useId, useRef, useState } from "react";
import {
  VERTEX_VIZ_CANVAS_CLASS,
  VERTEX_VIZ_SURFACE_CLASS,
  VERTEX_VIZ_VARS,
} from "../../features/viz/vertex-viz-tokens.ts";
import { centerMarkedRow } from "./center-marked-row.ts";
import {
  buildStrikeProfile,
  STRIKE_PROFILE_LABELS,
  STRIKE_PROFILE_METRICS,
  type StrikeProfileBarRow,
  type StrikeProfileMetric,
  type StrikeProfileSnapshot,
} from "./strike-profiles-model.ts";

// "Strike profiles" section of the options analytics panel: open interest, flow volume, net
// premium and max pain by strike on one ladder (highest strike at the top) with a spot line.
// Research only; nothing here places or changes orders.

const headCell =
  "py-1.5 pr-3 text-right font-normal text-[var(--vx-viz-muted)]";
const numCell =
  "py-1.5 pr-3 text-right font-mono tabular-nums text-[var(--vx-viz-ink)]";

const SplitBar = ({
  row,
  metric,
}: {
  readonly row: StrikeProfileBarRow;
  readonly metric: StrikeProfileMetric;
}) => (
  <div aria-hidden="true" className="flex h-3.5 items-center">
    <div className="flex h-full w-1/2 justify-end border-[var(--vx-viz-grid)] border-r pr-px">
      <div
        className="h-full rounded-l-sm"
        data-bar={metric === "netPremium" ? "bearish" : "puts"}
        style={{
          backgroundColor: VERTEX_VIZ_VARS.bear,
          opacity: 0.85,
          width: `${row.left * 100}%`,
        }}
      />
    </div>
    <div className="flex h-full w-1/2 pl-px">
      <div
        className="h-full rounded-r-sm"
        data-bar={metric === "netPremium" ? "bullish" : "calls"}
        style={{
          backgroundColor: VERTEX_VIZ_VARS.bull,
          opacity: 0.85,
          width: `${row.right * 100}%`,
        }}
      />
    </div>
  </div>
);

export interface StrikeProfilesPanelProps {
  readonly snapshot: StrikeProfileSnapshot;
}

export const StrikeProfilesPanel = ({ snapshot }: StrikeProfilesPanelProps) => {
  const id = useId();
  const group = useId();
  const [metric, setMetric] = useState<StrikeProfileMetric>("openInterest");
  const scroller = useRef<HTMLDivElement>(null);
  const view = buildStrikeProfile(metric, snapshot);
  // Centre the spot line when the data or the profile changes.
  useEffect(() => {
    centerMarkedRow(scroller.current, "[data-spot-line]");
  }, [snapshot, metric]);
  const spotRow =
    view.kind === "ladder" && view.spotLabel !== null ? (
      <TableRow className="border-0 hover:bg-transparent" data-spot-line="">
        <TableCell className="p-0" colSpan={view.layout === "split" ? 4 : 3}>
          {/* Label first, so a narrow screen shows it without scrolling the table. */}
          <div className="flex items-center gap-2 px-2 py-1">
            <span className="rounded bg-[var(--vx-viz-surface)] px-1.5 py-0.5 font-medium font-mono text-[var(--vx-viz-cyan)] text-xs tabular-nums">
              {view.spotLabel}
            </span>
            <div className="h-0 flex-1 border-[var(--vx-viz-cyan)] border-t-2 border-dashed" />
          </div>
        </TableCell>
      </TableRow>
    ) : null;
  return (
    <section
      aria-labelledby={id}
      className={`space-y-3 p-4 ${VERTEX_VIZ_CANVAS_CLASS}`}
      data-strike-profiles={metric}
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="font-semibold text-[var(--vx-viz-ink)] text-sm" id={id}>
          Strike profiles
        </h3>
        <fieldset className="space-y-1">
          <legend className="sr-only">Profile</legend>
          <div
            className={`inline-flex flex-wrap gap-1 p-0.5 ${VERTEX_VIZ_SURFACE_CLASS}`}
          >
            {STRIKE_PROFILE_METRICS.map((option) => (
              <label
                className="inline-flex min-h-11 min-w-11 cursor-pointer items-center rounded px-3 text-[var(--vx-viz-muted)] text-xs transition-colors hover:text-[var(--vx-viz-ink)] has-[:checked]:bg-[var(--vx-viz-canvas)] has-[:checked]:font-medium has-[:checked]:text-[var(--vx-viz-ink)] has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-[var(--vx-viz-gold)]"
                key={option}
              >
                <input
                  checked={metric === option}
                  className="sr-only"
                  name={group}
                  onChange={() => setMetric(option)}
                  type="radio"
                  value={option}
                />
                {STRIKE_PROFILE_LABELS[option]}
              </label>
            ))}
          </div>
        </fieldset>
      </div>
      <div className="space-y-0.5">
        {view.captions.map((caption) => (
          <p className="text-[var(--vx-viz-muted)] text-xs" key={caption}>
            {caption}
          </p>
        ))}
      </div>
      {view.kind === "message" ? (
        <p className="text-[var(--vx-viz-muted)] text-xs" role="status">
          {view.message}
        </p>
      ) : (
        <div
          className="max-h-96 overflow-auto rounded border border-[var(--vx-viz-grid)] bg-[var(--vx-viz-canvas)]"
          ref={scroller}
        >
          <Table
            className="w-full whitespace-nowrap text-xs"
            containerClassName="overflow-visible"
          >
            <TableHeader className="sticky top-0 z-10 bg-[var(--vx-viz-surface)]">
              <TableRow className="border-[var(--vx-viz-grid)] border-b hover:bg-transparent">
                <TableHead className={headCell} scope="col">
                  {view.columns[0]}
                </TableHead>
                <TableHead className={headCell} scope="col">
                  {view.columns[1]}
                </TableHead>
                <TableHead className={headCell} scope="col">
                  <span className="sr-only">Bar</span>
                </TableHead>
                {view.layout === "split" ? (
                  <TableHead
                    className="py-1.5 pl-3 text-left font-normal text-[var(--vx-viz-muted)]"
                    scope="col"
                  >
                    {view.columns[2]}
                  </TableHead>
                ) : null}
              </TableRow>
            </TableHeader>
            <TableBody>
              {view.spotAfter === -1 ? spotRow : null}
              {view.rows.map((row, index) => (
                <ProfileRow
                  after={index === view.spotAfter ? spotRow : null}
                  key={row.strike}
                  layout={view.layout}
                  metric={metric}
                  row={row}
                />
              ))}
            </TableBody>
          </Table>
        </div>
      )}
    </section>
  );
};

const ProfileRow = ({
  row,
  layout,
  metric,
  after,
}: {
  readonly row: StrikeProfileBarRow;
  readonly layout: "split" | "single";
  readonly metric: StrikeProfileMetric;
  readonly after: ReactNode;
}) => (
  <>
    <TableRow
      className="border-[var(--vx-viz-grid)]/60 border-b hover:bg-[var(--vx-viz-surface)]/70"
      data-max-pain-row={row.maxPain ? "" : undefined}
      style={
        row.maxPain
          ? {
              backgroundColor:
                "color-mix(in srgb, var(--vx-viz-gold-accent) 14%, transparent)",
            }
          : undefined
      }
      title={row.title}
    >
      <TableCell className={numCell}>
        <span className="text-[var(--vx-viz-muted)]">{row.strike}</span>
        {row.maxPain ? (
          <span className="ml-2 inline-flex items-center rounded border border-[var(--vx-viz-gold)]/60 bg-[var(--vx-viz-surface)] px-1.5 py-0.5 font-medium font-sans text-[10px] text-[var(--vx-viz-gold)]">
            max pain
          </span>
        ) : null}
      </TableCell>
      <TableCell className={numCell}>{row.leftText}</TableCell>
      <TableCell className="w-1/2 min-w-24 py-1">
        {row.barText === null ? null : (
          <span className="sr-only">{row.barText}</span>
        )}
        {layout === "split" ? (
          <SplitBar metric={metric} row={row} />
        ) : (
          <div aria-hidden="true" className="flex h-3.5 items-center">
            <div
              className="h-full rounded-sm"
              data-bar="payout"
              style={{
                backgroundColor: row.maxPain
                  ? VERTEX_VIZ_VARS.goldAccent
                  : VERTEX_VIZ_VARS.purple,
                opacity: row.maxPain ? 0.9 : 0.8,
                width: `${row.right * 100}%`,
              }}
            />
          </div>
        )}
      </TableCell>
      {layout === "split" ? (
        <TableCell className="py-1.5 pl-3 text-left font-mono text-[var(--vx-viz-ink)] tabular-nums">
          {row.rightText}
        </TableCell>
      ) : null}
    </TableRow>
    {after}
  </>
);
