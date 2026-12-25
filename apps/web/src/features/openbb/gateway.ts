import {
  type ApiClient,
  type CongressTradesFeedOutput,
  type CongressTradeWindow,
  createApiClient,
  OPENBB_CATALYST_MAX_LIMIT,
  type OPENBB_SEC_CATALYST_KINDS,
  type OPENBB_SEC_FORENSIC_FORMS,
  type OpenbbCotOutput,
  type OpenbbEventsOutput,
  type OpenbbFomcDiffOutput,
  type OpenbbInsiderClustersOutput,
  type OpenbbIpoLockupCalendarOutput,
  type OpenbbIvHistoryHorizon,
  type OpenbbIvHistoryOutput,
  type OpenbbMacroOutput,
  type OpenbbSecForensicDiffOutput,
  type OpenbbSecOutput,
  type OpenbbShortSqueezeDilutionOutput,
  type OpenbbShortsOutput,
  type OpenbbStatusOutput,
  type OpenbbVolContextOutput,
  type SmartMoneyRankingOutput,
  type SmartMoneySessionWindow,
} from "@darkfactory/api";

// Browser access to the read-only openbb.* and symbol-scoped smart-money procedures (operator session).

/** A request with no answer after this long shows when it started, with Retry. */
export const OPENBB_REQUEST_TIMEOUT_MS = 30_000;

export type CatalystKind = (typeof OPENBB_SEC_CATALYST_KINDS)[number];
export type ForensicForm = (typeof OPENBB_SEC_FORENSIC_FORMS)[number];

/** Filter of the lockup and offering calendar; the reply holds at most OPENBB_CATALYST_MAX_LIMIT rows. */
export type CatalystQuery = Readonly<{
  fromDate: string;
  kinds?: readonly CatalystKind[];
  symbol?: string;
  toDate?: string;
}>;

export interface OpenbbGateway {
  readonly congressFeed?: (
    symbol: string,
    days: CongressTradeWindow
  ) => Promise<CongressTradesFeedOutput>;
  readonly cot: (weeks: number) => Promise<OpenbbCotOutput>;
  readonly events: (from: string, to: string) => Promise<OpenbbEventsOutput>;
  /** The newest FOMC statement and projections against the ones before them. */
  readonly fomcDiff: () => Promise<OpenbbFomcDiffOutput>;
  readonly insiderClusters?: (
    symbol: string,
    days: 7 | 14 | 30
  ) => Promise<OpenbbInsiderClustersOutput>;
  readonly ipoLockupCalendar: (
    query: CatalystQuery
  ) => Promise<OpenbbIpoLockupCalendarOutput>;
  readonly ivHistory: (
    symbol: string,
    sessions?: OpenbbIvHistoryHorizon
  ) => Promise<OpenbbIvHistoryOutput>;
  /** `ids` limits the reply to the named series; without it every series is returned. */
  readonly macro: (
    from: string,
    ids?: readonly string[]
  ) => Promise<OpenbbMacroOutput>;
  readonly sec: (symbol: string) => Promise<OpenbbSecOutput>;
  /** The newest filing of `formType` against the one before it of the same form. */
  readonly secForensicDiff: (
    symbol: string,
    formType: ForensicForm
  ) => Promise<OpenbbSecForensicDiffOutput>;
  readonly shortSqueezeDilution: (
    symbol: string
  ) => Promise<OpenbbShortSqueezeDilutionOutput>;
  readonly shorts: (
    symbol: string,
    days: number
  ) => Promise<OpenbbShortsOutput>;
  readonly smartMoneyRanking?: (
    symbol: string,
    sessions: SmartMoneySessionWindow
  ) => Promise<SmartMoneyRankingOutput>;
  /** Newest run of each ingest job (the blocked-upstream notices of the Markets page). */
  readonly status: () => Promise<OpenbbStatusOutput>;
  readonly volContext: () => Promise<OpenbbVolContextOutput>;
}

/** Narrow gateway slice for components that only read rolling IV rank/percentile history. */
export type IvHistoryGateway = Pick<OpenbbGateway, "ivHistory">;

export const createBrowserOpenbbGateway = (): OpenbbGateway => {
  let client: ApiClient | undefined;
  const ensure = (): ApiClient => {
    client ??= createApiClient({ baseUrl: window.location.origin });
    return client;
  };
  return Object.freeze({
    congressFeed: (symbol: string, days: CongressTradeWindow) =>
      ensure().congressTrades.feed({ days, ticker: symbol }),
    cot: (weeks: number) => ensure().openbb.cot({ weeks }),
    events: (from: string, to: string) => ensure().openbb.events({ from, to }),
    fomcDiff: () => ensure().openbb.fomcDiff({}),
    insiderClusters: (symbol: string, days: 7 | 14 | 30) =>
      ensure().openbb.insiderClusters({ days, symbol }),
    ipoLockupCalendar: (query: CatalystQuery) =>
      ensure().openbb.ipoLockupCalendar({
        ...query,
        limit: OPENBB_CATALYST_MAX_LIMIT,
      }),
    ivHistory: (symbol: string, sessions?: OpenbbIvHistoryHorizon) =>
      ensure().openbb.ivHistory(
        sessions === undefined ? { symbol } : { sessions, symbol }
      ),
    macro: (from: string, ids?: readonly string[]) =>
      ensure().openbb.macro(
        ids === undefined ? { from } : { from, ids: [...ids] }
      ),
    sec: (symbol: string) => ensure().openbb.sec({ symbol }),
    secForensicDiff: (symbol: string, formType: ForensicForm) =>
      ensure().openbb.secForensicDiff({ formType, symbol }),
    shortSqueezeDilution: (symbol: string) =>
      ensure().openbb.shortSqueezeDilution({ symbol }),
    shorts: (symbol: string, days: number) =>
      ensure().openbb.shorts({ days, symbol }),
    smartMoneyRanking: (symbol: string, sessions: SmartMoneySessionWindow) =>
      ensure().smartMoney.ranking({
        sessions,
        sort: "net_bullish",
        ticker: symbol,
      }),
    status: () => ensure().openbb.status({}),
    volContext: () => ensure().openbb.volContext({}),
  });
};
