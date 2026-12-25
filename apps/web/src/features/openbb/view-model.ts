import {
  OPENBB_CFE_FALLBACK_NOTE,
  OPENBB_YAHOO_FALLBACK_NOTE,
  type OpenbbCotOutput,
  type OpenbbEventsOutput,
  type OpenbbIvOneYear,
  type OpenbbMacroOutput,
  type OpenbbShortsOutput,
  type OpenbbStatusOutput,
  type OpenbbVolContextOutput,
} from "@darkfactory/api";

// Pure view models of the OpenBB panels (/markets, /flow, /stock/[symbol] filings tab).
// docs/vertex-rebuild/openbb.md. Research input only, never a trade signal.

/** A field the source sent as null in a collected row (not the never-collected state). */
export const MISSING = "Not reported by source";
export const NOT_COLLECTED = "Not yet collected";

/** Main COT category per report type: leveraged funds (TFF), managed money (disaggregated). */
const COT_MAIN_CATEGORY = {
  disaggregated: "managed_money",
  tff: "leveraged_funds",
} as const;
/** Reports back for the COT change column. */
export const COT_CHANGE_WEEKS = 4;
/** Weeks of COT history the panel requests (the change needs 4 earlier reports, holidays shift). */
export const COT_REQUEST_WEEKS = 8;
/** Days the report COT_CHANGE_WEEKS rows earlier may be off 28 days (holiday weeks move it). */
const COT_CHANGE_TOLERANCE_DAYS = 3;
/** History the macro table requests; it shows each series' newest point. */
export const MACRO_HISTORY_DAYS = 400;
export const EVENTS_AHEAD_DAYS = 14;
const SHORT_VOLUME_SESSIONS = 20;

const NY_DATE = new Intl.DateTimeFormat("en-CA", {
  day: "2-digit",
  month: "2-digit",
  timeZone: "America/New_York",
  year: "numeric",
});
const COMPACT = new Intl.NumberFormat("en-US", {
  maximumFractionDigits: 1,
  notation: "compact",
});
// Counts (for example futures contracts): no decimals, grouped.
const WHOLE = new Intl.NumberFormat("en-US", { maximumFractionDigits: 0 });

const NY_DATE_TIME = new Intl.DateTimeFormat("en-US", {
  day: "numeric",
  hour: "numeric",
  minute: "2-digit",
  month: "short",
  timeZone: "America/New_York",
});
/** A time in New York, for example `Nov 19, 5:45 PM ET`. */
export const nyDateTime = (at: Date): string =>
  // Some runtimes put a narrow no-break space before AM/PM.
  `${NY_DATE_TIME.format(at).replace(/\u202f/gu, " ")} ET`;

export type OpenbbRuns = OpenbbStatusOutput["runs"];

/**
 * The notice of a panel whose ingest job is in a blocked streak (its newest runs were all refused
 * by the upstream host), or null. It names the reason, since when, and the next retry, and says
 * where the rows come from when the panel has rows.
 */
export const blockedNotice = (
  runs: OpenbbRuns,
  job: string,
  hasRows = true
): string | null => {
  const run = runs.find((candidate) => candidate.job === job);
  if (run === undefined || run.blocked === null) return null;
  const reason = run.error ?? "the host refused the request";
  return `Blocked upstream: ${reason} since ${nyDateTime(run.blocked.since)}. Next retry: the first ingest run after ${nyDateTime(run.blocked.nextRetryAt)}.${hasRows ? " The rows below are from the last good run." : ""}`;
};

/** The VX curve notice when the newest cboe-vx-curve run took its rows from the CFE file, or null. */
export const vxSourceNotice = (runs: OpenbbRuns): string | null =>
  runs
    .find((run) => run.job === "cboe-vx-curve")
    ?.warnings.some((warning) => warning.includes(OPENBB_CFE_FALLBACK_NOTE))
    ? "Source of the newest rows: CFE daily settlement file, because the Cboe curve read failed. Settlement prices differ slightly from the Cboe end-of-day quotes of earlier rows."
    : null;

/**
 * The Core 7 IV notice when the newest cboe-option-iv run took rows from the Yahoo chain, or
 * null. It names only the symbols whose per-symbol warning carries the marker (a mixed run
 * keeps its Cboe symbols unlisted). The fetcher writes `cboe chain <SYM>: ... <marker> ...`.
 * A first-use marker counts only when the run persisted every row it received: the tick
 * records the fetcher warnings even when ingest chunks failed, and the notice must not claim
 * Yahoo rows the database does not hold. The carry-forward skip warning
 * (`... earlier this session; skipped the re-fetch`) counts on its own — the fetcher only
 * writes it after a fully stored run (the same rule as its session guard).
 */
export const ivSourceNotice = (runs: OpenbbRuns): string | null => {
  const run = runs.find((candidate) => candidate.job === "cboe-option-iv");
  if (run === undefined) return null;
  const wroteAll = run.rowsReceived > 0 && run.rowsWritten === run.rowsReceived;
  const symbols = [
    ...new Set(
      run.warnings
        .filter(
          (warning) =>
            warning.includes(OPENBB_YAHOO_FALLBACK_NOTE) &&
            (wroteAll || warning.includes("skipped the re-fetch"))
        )
        .map(
          (warning) => /^cboe chain ([A-Z0-9.^=-]{1,16}):/u.exec(warning)?.[1]
        )
        .filter((symbol): symbol is string => symbol !== undefined)
    ),
  ].sort();
  if (symbols.length === 0) return null;
  return `Source of the newest rows: Yahoo option chain for ${symbols.join(", ")} (Yahoo implied volatility, Black-Scholes greeks), because the Cboe chain read failed. Yahoo values differ from Cboe values. The IV history column shows whether Yahoo rows are in each own option-chain percentile sample; this notice and the table come from separate reads.`;
};

/** New York calendar date of `now`, shifted by `days`. */
export const nyDate = (now: Date, days = 0): string =>
  new Date(Date.parse(`${NY_DATE.format(now)}T00:00:00Z`) + days * 86_400_000)
    .toISOString()
    .slice(0, 10);

export const formatNumber = (value: number | null, digits = 2): string =>
  value === null ? MISSING : value.toFixed(digits);
/** A decimal (0.153) as a percent (15.3%). */
export const formatPercent = (value: number | null, digits = 1): string =>
  value === null ? MISSING : `${(value * 100).toFixed(digits)}%`;
export const formatCompact = (value: number | null): string =>
  value === null ? MISSING : COMPACT.format(value);
export const formatSignedCompact = (value: number | null): string =>
  value === null ? MISSING : `${value > 0 ? "+" : ""}${COMPACT.format(value)}`;

/** A macro value in its unit; dollar series (TGA, SOMA, WALCL, GDP, NCBEILQ027S) compact as $1.2T. */
export const formatMacroValue = (
  value: number | null,
  unit: string
): string => {
  if (value === null) return MISSING;
  if (unit === "usd") return `$${COMPACT.format(value)}`;
  if (unit === "millions of usd")
    return `$${COMPACT.format(value * 1_000_000)}`;
  if (unit === "billions of usd")
    return `$${COMPACT.format(value * 1_000_000_000)}`;
  if (unit === "contracts") return `${WHOLE.format(value)} contracts`;
  return `${value.toFixed(2)} ${unit}`;
};

/** Newest date of a list, or null when empty. */
export const newestDate = (dates: readonly string[]): string | null =>
  [...dates].sort().at(-1) ?? null;

export type VxCurveRow = Readonly<{
  contractMonth: string;
  latest: number | null;
  earlier: number | null;
  change: number | null;
}>;

/** Latest and 5-sessions-earlier VX curve side by side, by contract month. */
export const vxCurveRows = (
  curve: OpenbbVolContextOutput["vxCurve"]
): VxCurveRow[] => {
  const latest = new Map(
    (curve.latest?.points ?? []).map((point) => [
      point.contractMonth,
      point.price,
    ])
  );
  const earlier = new Map(
    (curve.earlier?.points ?? []).map((point) => [
      point.contractMonth,
      point.price,
    ])
  );
  return [...new Set([...latest.keys(), ...earlier.keys()])]
    .sort()
    .map((contractMonth) => {
      const now = latest.get(contractMonth) ?? null;
      const before = earlier.get(contractMonth) ?? null;
      return {
        change: now === null || before === null ? null : now - before,
        contractMonth,
        earlier: before,
        latest: now,
      };
    });
};

export type IvTableRow = Readonly<{
  underlying: string;
  /** Date of the option-chain snapshot row, or null when only the 1-year proxy basis is stored. */
  asOf: string | null;
  atmIv30d: number | null;
  ivPercentile: number | null;
  ivRank: number | null;
  basis: OpenbbIvOneYear["basis"];
  proxyIndex: OpenbbIvOneYear["proxyIndex"];
  basisSessions: number;
  basisAsOf: string | null;
  basisReason: string | null;
  skew25d: number | null;
  gammaFlip: number | null;
  callWall: number | null;
  putWall: number | null;
  historyState:
    | OpenbbVolContextOutput["ivDaily"][number]["historyState"]
    | null;
}>;

/**
 * A vol ratio (top / bottom close), or why there is none: an index that was never collected, closes
 * from different sessions, or a bottom close of 0 (the server's `ratio` returns null for each).
 */
export const volRatioText = (
  value: number | null,
  [topId, bottomId]: readonly [string, string],
  indices: OpenbbVolContextOutput["indices"]
): string => {
  if (value !== null) return value.toFixed(3);
  const top = indices.find((index) => index.id === topId);
  const bottom = indices.find((index) => index.id === bottomId);
  if (top === undefined || bottom === undefined) {
    const missing = [
      top === undefined ? topId : null,
      bottom === undefined ? bottomId : null,
    ]
      .filter((id) => id !== null)
      .join(", ");
    return `${NOT_COLLECTED} (${missing})`;
  }
  return top.date === bottom.date
    ? `Not computable (${bottomId} close is 0)`
    : `Not computable (${topId} ${top.date}, ${bottomId} ${bottom.date})`;
};

/** 1-year IV percentile / IV rank cell (0-100 each), or why it is unavailable. */
export const ivStandingText = (
  row: Pick<IvTableRow, "ivPercentile" | "ivRank">
): string => {
  if (row.ivPercentile === null) return "Not computable";
  if (row.ivRank === null) return `${row.ivPercentile.toFixed(0)} / Flat range`;
  return `${row.ivPercentile.toFixed(0)} / ${row.ivRank.toFixed(0)}`;
};

/** 1-year IV basis cell: own ATM IV or volatility-index proxy with sessions and as-of, else reason. */
export const ivBasisText = (
  row: Pick<
    IvTableRow,
    "basis" | "basisAsOf" | "basisReason" | "basisSessions" | "proxyIndex"
  >
): string => {
  const note = row.basisReason === null ? "" : ` · ${row.basisReason}`;
  if (row.basis === "own_atm_iv") {
    return `Own ATM IV (${row.basisSessions}d, ${row.basisAsOf})${note}`;
  }
  if (row.basis === "vol_index_proxy") {
    return `${row.proxyIndex} proxy (${row.basisSessions}d, ${row.basisAsOf})${note}`;
  }
  return row.basisReason ?? NOT_COLLECTED;
};

/**
 * Per-underlying source caveat for the same sample used by the IV percentile. A volatility-index
 * proxy percentile uses no option-chain rows, so the own rows' source state does not apply to it.
 */
export const ivHistoryText = (
  row: Pick<IvTableRow, "basis" | "historyState">
): string => {
  if (row.basis === "vol_index_proxy") return "Proxy index basis";
  const state = row.historyState;
  if (state === null) return NOT_COLLECTED;
  if (state === "affected") return "Yahoo IV in sample";
  if (state === "clean") return "Cboe only";
  return "Source not verified";
};

/** 13F option column: put or call, and a plain share holding (empty type) named as such. */
export const optionTypeText = (optionType: string): string =>
  optionType === "" ? "Shares (no option)" : optionType;

/** Newest date across option-chain snapshots and 1-year IV basis readings, or null when empty. */
export const ivPanelDate = (
  rows: readonly Pick<IvTableRow, "asOf" | "basisAsOf">[]
): string | null =>
  newestDate(
    rows.flatMap((row) =>
      [row.asOf, row.basisAsOf].filter((day): day is string => day !== null)
    )
  );

/** Core 7 IV rows in canonical order, combining option-chain snapshots with 1-year IV standing. */
export const ivTableRows = (
  rows: OpenbbVolContextOutput["ivDaily"],
  oneYear: OpenbbVolContextOutput["ivOneYear"]
): IvTableRow[] => {
  const dailyByUnderlying = new Map(rows.map((row) => [row.underlying, row]));
  return oneYear.flatMap((standing) => {
    const daily = dailyByUnderlying.get(standing.underlying);
    if (daily === undefined && standing.basis === null) return [];
    return [
      {
        asOf: daily?.asOf ?? null,
        atmIv30d: daily?.atmIv30d ?? null,
        basis: standing.basis,
        basisAsOf: standing.asOf,
        basisReason: standing.reason,
        basisSessions: standing.sessions,
        callWall: daily?.callWall ?? null,
        gammaFlip: daily?.gammaFlip ?? null,
        historyState: daily?.historyState ?? null,
        ivPercentile: standing.ivPercentile,
        ivRank: standing.ivRank,
        proxyIndex: standing.proxyIndex,
        putWall: daily?.putWall ?? null,
        skew25d:
          daily === undefined ||
          daily.putIv25d30d === null ||
          daily.callIv25d30d === null
            ? null
            : daily.putIv25d30d - daily.callIv25d30d,
        underlying: standing.underlying,
      },
    ];
  });
};

export type CotSummaryRow = Readonly<{
  market: string;
  category: string;
  reportDate: string;
  net: number;
  change: number | null;
}>;

const daysBetween = (later: string, earlier: string): number =>
  (Date.parse(`${later}T00:00:00Z`) - Date.parse(`${earlier}T00:00:00Z`)) /
  86_400_000;

/**
 * Latest net per market (main category) and its change against the report COT_CHANGE_WEEKS rows
 * earlier, accepted only when that report is 28 ± 3 days older; else the change is null.
 */
export const cotSummary = (rows: OpenbbCotOutput["rows"]): CotSummaryRow[] => {
  const byMarket = new Map<string, OpenbbCotOutput["rows"]>();
  for (const row of rows) {
    if (row.category !== COT_MAIN_CATEGORY[row.reportType]) continue;
    byMarket.set(row.market, [...(byMarket.get(row.market) ?? []), row]);
  }
  return [...byMarket.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([market, marketRows]) => {
      const newestFirst = [...marketRows].sort((a, b) =>
        b.reportDate.localeCompare(a.reportDate)
      );
      const latest = newestFirst[0] as (typeof newestFirst)[number];
      const earlier = newestFirst[COT_CHANGE_WEEKS];
      const aligned =
        earlier !== undefined &&
        Math.abs(
          daysBetween(latest.reportDate, earlier.reportDate) -
            7 * COT_CHANGE_WEEKS
        ) <= COT_CHANGE_TOLERANCE_DAYS;
      return {
        category: latest.category,
        change: aligned ? latest.net - earlier.net : null,
        market,
        net: latest.net,
        reportDate: latest.reportDate,
      };
    });
};

export type MacroRow = Readonly<{
  id: string;
  name: string;
  unit: string;
  value: number | null;
  asOf: string | null;
}>;

/** Newest value and its date of every macro series. */
export const macroRows = (series: OpenbbMacroOutput["series"]): MacroRow[] =>
  series.map((row) => {
    const last = row.points.at(-1);
    return {
      asOf: last?.date ?? null,
      id: row.id,
      name: row.name,
      unit: row.unit,
      value: last?.value ?? null,
    };
  });

/** Events from `today` through EVENTS_AHEAD_DAYS days ahead. */
export const upcomingEvents = (
  events: OpenbbEventsOutput["events"],
  today: string
): OpenbbEventsOutput["events"] => {
  const until = nyDate(new Date(`${today}T12:00:00Z`), EVENTS_AHEAD_DAYS);
  return events.filter((event) => event.date >= today && event.date <= until);
};

export type OtcWeekRow = Readonly<{
  weekStart: string;
  ats: number;
  nonAts: number;
}>;

/** Weekly off-exchange shares (ATS and non-ATS), newest week first. */
export const otcWeeks = (
  rows: OpenbbShortsOutput["otcWeekly"]
): OtcWeekRow[] => {
  const weeks = new Map<string, { ats: number; nonAts: number }>();
  for (const row of rows) {
    const week = weeks.get(row.weekStart) ?? { ats: 0, nonAts: 0 };
    if (row.venue === "ats") week.ats += row.shares;
    else week.nonAts += row.shares;
    weeks.set(row.weekStart, week);
  }
  return [...weeks.entries()]
    .sort(([a], [b]) => b.localeCompare(a))
    .map(([weekStart, week]) => ({ ...week, weekStart }));
};

/** The newest SHORT_VOLUME_SESSIONS daily short volume rows, newest first. */
export const recentShortVolume = (
  rows: OpenbbShortsOutput["shortVolume"]
): OpenbbShortsOutput["shortVolume"] =>
  [...rows]
    .sort((a, b) => b.date.localeCompare(a.date))
    .slice(0, SHORT_VOLUME_SESSIONS);
