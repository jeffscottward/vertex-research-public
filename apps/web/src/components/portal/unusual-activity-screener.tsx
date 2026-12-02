// What: O25 Unusual activity screener table rendered on /stock/<sym>?tab=analytics and
// /smart-money. Matches mocks/O25.svg (#141518 dark surface, #1d1f23 alternating row
// stripes, ticker/strike/vol-OI/vol/premium columns, green bullish / red bearish vol &
// vol/OI emphasis, 44x44px filter and sort controls). Research only.
"use client";

import { useId, useState } from "react";

import {
  VIZ_SURFACE_CLASS,
  VIZ_VAR,
} from "../../features/viz/chart-palette.ts";
import {
  filterAndSortUnusualRows,
  type UnusualActivityRow,
  type UnusualSentiment,
  type UnusualSortKey,
} from "../../features/viz/unusual-activity-model.ts";
import { tickerHref } from "../../lib/ticker-href.ts";

export interface UnusualActivityScreenerProps {
  readonly emptyMessage?: string;
  readonly linkTickers?: boolean;
  readonly maxRows?: number;
  readonly rows: readonly UnusualActivityRow[];
  readonly subtitle?: string;
}

const SENTIMENT_COLOR: Readonly<Record<UnusualSentiment, string>> = {
  bearish: VIZ_VAR.red,
  bullish: VIZ_VAR.green,
  neutral: VIZ_VAR.text,
};

const CONTROL_BUTTON =
  "inline-flex min-h-11 items-center rounded-md border px-3 font-medium text-xs focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring";

export const UnusualActivityScreener = ({
  emptyMessage = "No unusual option contracts matched in this window.",
  linkTickers = false,
  maxRows = 15,
  rows,
  subtitle,
}: UnusualActivityScreenerProps) => {
  const headingId = useId();
  const [onlyVolOverOi, setOnlyVolOverOi] = useState(false);
  const [sortBy, setSortBy] = useState<UnusualSortKey>("premium");
  const visible = filterAndSortUnusualRows(rows, {
    onlyVolOverOi,
    sortBy,
  }).slice(0, maxRows);

  return (
    <section
      aria-labelledby={headingId}
      className={`${VIZ_SURFACE_CLASS} space-y-3 p-3`}
      data-unusual-activity-screener=""
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="space-y-0.5">
          <h4 className="font-medium text-xs" id={headingId}>
            Unusual activity
          </h4>
          {subtitle === undefined ? null : (
            <p className="text-xs" style={{ color: VIZ_VAR.muted }}>
              {subtitle}
            </p>
          )}
        </div>
        {rows.length > 0 ? (
          <div className="flex flex-wrap items-center gap-2">
            <button
              aria-pressed={onlyVolOverOi}
              className={`${CONTROL_BUTTON} ${
                onlyVolOverOi
                  ? "border-[#0284c7] bg-[#0284c7]/15 text-[#0284c7] dark:border-[#38bdf8] dark:bg-[#38bdf8]/15 dark:text-[#38bdf8]"
                  : "border-[#d8dce2] bg-transparent dark:border-[#2a2c31]"
              }`}
              data-unusual-filter-vol-oi=""
              onClick={() => setOnlyVolOverOi((prev) => !prev)}
              type="button"
            >
              Vol &gt; OI only
            </button>
            <button
              className={`${CONTROL_BUTTON} border-[#d8dce2] bg-transparent dark:border-[#2a2c31]`}
              data-unusual-sort=""
              onClick={() =>
                setSortBy((prev) => (prev === "premium" ? "volOi" : "premium"))
              }
              type="button"
            >
              Sort: {sortBy === "premium" ? "Premium" : "Vol / OI"}
            </button>
          </div>
        ) : null}
      </div>

      {visible.length === 0 ? (
        <p
          className="text-xs"
          data-unusual-activity-empty=""
          style={{ color: VIZ_VAR.muted }}
        >
          {onlyVolOverOi && rows.length > 0
            ? "No unusual contracts reported volume above open interest in this window."
            : emptyMessage}
        </p>
      ) : (
        <div className="max-h-80 overflow-auto">
          <table
            aria-label="Unusual option activity"
            className="w-full min-w-[28rem] border-collapse whitespace-nowrap text-xs"
            data-unusual-activity-table=""
          >
            <thead>
              <tr
                className="border-b text-left"
                style={{
                  borderColor: VIZ_VAR.grid,
                  color: VIZ_VAR.muted,
                }}
              >
                <th className="px-2 py-2 font-medium" scope="col">
                  ticker
                </th>
                <th className="px-2 py-2 font-medium" scope="col">
                  strike
                </th>
                <th className="px-2 py-2 text-right font-medium" scope="col">
                  vol/OI
                </th>
                <th className="px-2 py-2 text-right font-medium" scope="col">
                  vol
                </th>
                <th className="px-2 py-2 text-right font-medium" scope="col">
                  premium
                </th>
              </tr>
            </thead>
            <tbody>
              {visible.map((row, index) => (
                <tr
                  data-unusual-row={row.id}
                  key={row.id}
                  style={{
                    backgroundColor:
                      index % 2 === 1 ? VIZ_VAR.rowAlt : "transparent",
                  }}
                >
                  <td className="px-2 py-2 font-medium font-mono">
                    {linkTickers ? (
                      <a
                        className="inline-flex min-h-11 items-center rounded-xs underline decoration-dotted underline-offset-2 hover:decoration-solid focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                        href={`${tickerHref(row.ticker)}?tab=analytics`}
                      >
                        {row.ticker}
                      </a>
                    ) : (
                      row.ticker
                    )}
                  </td>
                  <td className="px-2 py-2 font-mono" title={row.contract}>
                    <span>{row.strikeLabel}</span>
                    <span
                      className="ml-1.5 text-[11px]"
                      style={{ color: VIZ_VAR.muted }}
                    >
                      {row.expiry.slice(5)}
                    </span>
                  </td>
                  <td
                    className="px-2 py-2 text-right font-medium font-mono tabular-nums"
                    style={{ color: SENTIMENT_COLOR[row.sentiment] }}
                    title={row.volOiTitle}
                  >
                    {row.volOiLabel}
                  </td>
                  <td
                    className="px-2 py-2 text-right font-mono tabular-nums"
                    style={{ color: SENTIMENT_COLOR[row.sentiment] }}
                  >
                    {row.volLabel}
                  </td>
                  <td className="px-2 py-2 text-right font-mono tabular-nums">
                    {row.premiumLabel}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
};
