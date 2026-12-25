"use client";

import type {
  OpenbbFomcDiffOutput,
  OpenbbIpoLockupCalendarOutput,
  OpenbbSecForensicDiffOutput,
  OpenbbShortSqueezeDilutionOutput,
} from "@darkfactory/api";
import { Button, StatusBadge } from "@darkfactory/ui";
import { type ReactNode, useState } from "react";

import {
  accountingRows,
  type CalendarItem,
  calendarCapNotice,
  dotCellText,
  dotTable,
  eventDayText,
  FLAG_BADGES,
  factorLabel,
  flagText,
  hasSentenceChanges,
  horizonLabel,
  KIND_LABELS,
  LOCKUP_AHEAD_DAYS,
  lastRunText,
  lockupText,
  missingSectionsText,
  newestEventsFirst,
  OFFERING_BACK_DAYS,
  OFFERING_KINDS,
  offeringText,
  QUADRANT_LABELS,
  SECTION_LABELS,
  type ScoreView,
  SYMBOL_EVENT_BACK_DAYS,
  scoreView,
  sentenceChangeText,
  signalsText,
  stanceText,
  targetRateText,
  toneText,
  wordCountText,
} from "./catalyst-view-model.ts";
import type { ForensicForm, OpenbbGateway } from "./gateway.ts";
import {
  Block,
  type Column,
  DataTable,
  LoadStatus,
  useLoad,
} from "./panel-parts.tsx";
import { blockedNotice, nyDate, type OpenbbRuns } from "./view-model.ts";

// Fed and SEC catalyst panels: FOMC statement and projection changes, lockup expiries and share
// offerings on /markets; 10-K/10-Q red flags, the short squeeze and dilution score and the
// symbol's own lockups and offerings on the /stock/[symbol] filings tab. Every panel loads on its
// own, so one failed read never hides the others. Read-only research; never a trade signal.

const SourceLink = ({
  children,
  href,
}: Readonly<{ children: ReactNode; href: string }>) => (
  <a
    className="inline-flex min-h-11 items-center underline underline-offset-4"
    href={href}
    rel="noopener noreferrer"
    target="_blank"
  >
    {children}
  </a>
);

const Facts = ({
  rows,
}: Readonly<{
  rows: readonly (readonly [label: string, value: ReactNode])[];
}>) => (
  <dl className="grid gap-x-6 gap-y-3 p-4 text-sm sm:grid-cols-2">
    {rows.map(([label, value]) => (
      <div className="min-w-0" key={label}>
        <dt className="text-muted-foreground text-xs">{label}</dt>
        <dd className="break-words tabular-nums">{value}</dd>
      </div>
    ))}
  </dl>
);

const Note = ({ children }: Readonly<{ children: ReactNode }>) => (
  <p className="px-4 py-3 text-muted-foreground text-xs">{children}</p>
);

/** When the panel's job last stored rows; a blocked streak has its own notice at the top. */
const JobNote = ({
  hasRows,
  job,
  runs,
}: Readonly<{ hasRows: boolean; job: string; runs: OpenbbRuns }>) => {
  const text =
    blockedNotice(runs, job) === null ? lastRunText(runs, job, hasRows) : null;
  return text === null ? null : <Note>{text}</Note>;
};

const Sentences = ({
  count,
  sentences,
  title,
}: Readonly<{
  count: number;
  sentences: readonly string[];
  title: string;
}>) => (
  <div className="min-w-0 space-y-2" data-sentences={title.toLowerCase()}>
    <h3 className="font-medium text-sm">
      {title} ({count})
    </h3>
    {sentences.length === 0 ? (
      <p className="text-muted-foreground text-sm">None</p>
    ) : (
      <ul className="list-disc space-y-1.5 break-words pl-5 text-sm">
        {sentences.map((sentence) => (
          <li key={sentence}>{sentence}</li>
        ))}
      </ul>
    )}
    {count > sentences.length ? (
      <p className="text-muted-foreground text-xs">
        First {sentences.length} of {count} listed.
      </p>
    ) : null}
  </div>
);

type SentenceChange = Readonly<{
  addedCount: number;
  addedSentences: readonly string[];
  removedCount: number;
  removedSentences: readonly string[];
}>;

const SentenceChanges = ({ change }: Readonly<{ change: SentenceChange }>) => (
  <div className="grid gap-6 p-4 lg:grid-cols-2">
    <Sentences
      count={change.addedCount}
      sentences={change.addedSentences}
      title="Added"
    />
    <Sentences
      count={change.removedCount}
      sentences={change.removedSentences}
      title="Removed"
    />
  </div>
);

// ── /markets ────────────────────────────────────────────────────────────────

const FomcStatementBlock = ({
  diff,
  runs,
}: Readonly<{
  diff: OpenbbFomcDiffOutput["statementDiff"];
  runs: OpenbbRuns;
}>) => (
  <Block
    date={diff?.currentMeetingDate ?? null}
    id="fomc-statement"
    notices={[blockedNotice(runs, "fed-fomc-text", diff !== null)]}
    title="FOMC statement changes"
  >
    {diff === null ? (
      <p className="p-4 text-muted-foreground text-sm" data-empty="">
        No FOMC statement collected yet.
      </p>
    ) : (
      <>
        <Facts
          rows={[
            ["Target range", targetRateText(diff)],
            ["Wording", toneText(diff)],
            [
              "Length",
              wordCountText(diff.currentWordCount, diff.wordCountDelta),
            ],
            [
              "Statements",
              <span className="flex flex-wrap gap-x-4" key="statements">
                <SourceLink href={diff.currentSourceUrl}>
                  {diff.currentMeetingDate}
                </SourceLink>
                {diff.previousSourceUrl === null ? null : (
                  <SourceLink href={diff.previousSourceUrl}>
                    {`Compared with ${diff.previousMeetingDate}`}
                  </SourceLink>
                )}
              </span>,
            ],
          ]}
        />
        {diff.previousMeetingDate === null ? null : (
          <SentenceChanges change={diff} />
        )}
      </>
    )}
    <JobNote hasRows={diff !== null} job="fed-fomc-text" runs={runs} />
  </Block>
);

const FomcDotsBlock = ({
  runs,
  shift,
}: Readonly<{
  runs: OpenbbRuns;
  shift: OpenbbFomcDiffOutput["dotPlotShift"];
}>) => {
  const table = dotTable(shift?.shifts ?? []);
  const hasPrevious = shift !== null && shift.previousMeetingDate !== null;
  return (
    <Block
      date={shift?.currentMeetingDate ?? null}
      id="fomc-projections"
      notices={[blockedNotice(runs, "fed-fomc-text", shift !== null)]}
      title="Fed projection medians (SEP)"
    >
      <DataTable
        caption="Fed projection medians"
        columns={[
          ["Median", (row) => row.label],
          ...table.horizons.map(
            (horizon): Column<(typeof table.rows)[number]> => [
              horizonLabel(horizon),
              (row) => dotCellText(row.cells.get(horizon), hasPrevious),
            ]
          ),
        ]}
        empty="No Fed projections collected yet."
        minWidth="44rem"
        rowKey={(row) => row.variable}
        rows={table.rows}
      />
      {shift === null ? null : (
        <div className="space-y-1 border-t px-4 py-3 text-sm">
          <p data-fomc-stance="">{stanceText(shift)}</p>
          <SourceLink href={shift.currentSourceUrl}>
            {`Projections of ${shift.currentMeetingDate}`}
          </SourceLink>
        </div>
      )}
      <JobNote hasRows={shift !== null} job="fed-fomc-text" runs={runs} />
    </Block>
  );
};

/** Rows of a calendar table before "Show all". */
const CALENDAR_ROWS = 15;

const CalendarTable = ({
  caption,
  columns,
  empty,
  items,
}: Readonly<{
  caption: string;
  columns: readonly Column<CalendarItem>[];
  empty: string;
  items: readonly CalendarItem[];
}>) => {
  const [showAll, setShowAll] = useState(false);
  return (
    <>
      <DataTable
        caption={caption}
        columns={columns}
        empty={empty}
        minWidth="48rem"
        rowKey={(row) => `${row.accessionNumber}:${row.catalystKind}`}
        rows={showAll ? items : items.slice(0, CALENDAR_ROWS)}
      />
      {items.length <= CALENDAR_ROWS ? null : (
        <div className="border-t px-4 py-2">
          <Button
            aria-expanded={showAll}
            onClick={() => setShowAll(!showAll)}
            size="sm"
            variant="outline"
          >
            {showAll
              ? `Show the first ${CALENDAR_ROWS}`
              : `Show all ${items.length}`}
          </Button>
        </div>
      )}
    </>
  );
};

const CATALYST_JOB = "sec-equity-catalysts";
/** The market-wide part of the job reads IPO prospectuses only. */
const OFFERING_SCOPE =
  "The SEC collector looks for share offerings of the tracked stocks only.";

/** One calendar reply as a block: its table, the row-cap notice and the state of its job. */
const CalendarBlock = ({
  caption,
  columns,
  empty,
  id,
  items,
  reply,
  runs,
  scope,
  title,
}: Readonly<{
  caption: string;
  columns: readonly Column<CalendarItem>[];
  empty: string;
  id: string;
  items: readonly CalendarItem[];
  reply: OpenbbIpoLockupCalendarOutput;
  runs: OpenbbRuns;
  /** Which companies the rows can cover, when that is not the whole market. */
  scope?: string;
  title: string;
}>) => {
  const cap = calendarCapNotice(reply.items.length);
  return (
    <Block
      // The reply names today, not the age of its rows, so there is no as-of date.
      description={`Days counted from ${reply.asOfDate}`}
      id={id}
      notices={[blockedNotice(runs, CATALYST_JOB, items.length > 0)]}
      title={title}
    >
      <CalendarTable
        caption={caption}
        columns={columns}
        empty={empty}
        items={items}
      />
      {scope === undefined ? null : <Note>{scope}</Note>}
      {cap === null ? null : <Note>{cap}</Note>}
      <JobNote hasRows={items.length > 0} job={CATALYST_JOB} runs={runs} />
    </Block>
  );
};

const companyColumn: Column<CalendarItem> = [
  "Company",
  (row) =>
    row.symbol === null ? (
      row.companyName
    ) : (
      <a
        className="inline-flex min-h-11 items-center underline underline-offset-4"
        href={`/stock/${encodeURIComponent(row.symbol)}?tab=filings`}
      >
        {`${row.companyName} (${row.symbol})`}
      </a>
    ),
];
const filingColumn: Column<CalendarItem> = [
  "Filing",
  (row) => (
    <SourceLink href={row.sourceUrl}>
      {`${row.formType}, ${row.filedOn}`}
    </SourceLink>
  ),
];
const kindColumn: Column<CalendarItem> = [
  "Kind",
  (row) => KIND_LABELS[row.catalystKind],
];
const sizeColumn: Column<CalendarItem> = ["Size", offeringText];
const LOCKUP_COLUMNS: readonly Column<CalendarItem>[] = [
  ["Expiry", eventDayText],
  companyColumn,
  ["Lockup", lockupText],
  ["IPO size", offeringText],
  filingColumn,
];
const OFFERING_COLUMNS: readonly Column<CalendarItem>[] = [
  ["Filed", (row) => row.filedOn],
  companyColumn,
  kindColumn,
  sizeColumn,
  filingColumn,
];
const SYMBOL_EVENT_COLUMNS: readonly Column<CalendarItem>[] = [
  ["Event day", eventDayText],
  kindColumn,
  ["Lockup", lockupText],
  sizeColumn,
  filingColumn,
];

type CatalystPanelProps = Readonly<{
  gateway: OpenbbGateway;
  now: () => Date;
  runs: OpenbbRuns;
}>;

const FomcPanels = ({ gateway, runs }: Omit<CatalystPanelProps, "now">) => {
  const state = useLoad(() => gateway.fomcDiff(), "fomc");
  if (state.type !== "ready")
    return <LoadStatus state={state} what="FOMC changes" />;
  return (
    <>
      <FomcStatementBlock diff={state.data.statementDiff} runs={runs} />
      <FomcDotsBlock runs={runs} shift={state.data.dotPlotShift} />
    </>
  );
};

const LockupPanel = ({ gateway, now, runs }: CatalystPanelProps) => {
  const state = useLoad(
    () =>
      gateway.ipoLockupCalendar({
        fromDate: nyDate(now()),
        kinds: ["ipo_lockup_expiry"],
        toDate: nyDate(now(), LOCKUP_AHEAD_DAYS),
      }),
    "lockups"
  );
  if (state.type !== "ready")
    return <LoadStatus state={state} what="IPO lockup expiries" />;
  return (
    <CalendarBlock
      caption="IPO lockup expiries"
      columns={LOCKUP_COLUMNS}
      empty={`No stored IPO lockup expires in the next ${LOCKUP_AHEAD_DAYS} days.`}
      id="ipo-lockups"
      // The API dates an IPO without an expiry by its filing day; it has no place in this window.
      items={state.data.items.filter((item) => item.eventDate !== null)}
      reply={state.data}
      runs={runs}
      title={`IPO lockup expiries, next ${LOCKUP_AHEAD_DAYS} days`}
    />
  );
};

const OfferingPanel = ({ gateway, now, runs }: CatalystPanelProps) => {
  const state = useLoad(
    () =>
      gateway.ipoLockupCalendar({
        fromDate: nyDate(now(), -OFFERING_BACK_DAYS),
        kinds: OFFERING_KINDS,
      }),
    "offerings"
  );
  if (state.type !== "ready")
    return <LoadStatus state={state} what="Share offerings" />;
  return (
    <CalendarBlock
      caption="Share offerings"
      columns={OFFERING_COLUMNS}
      empty={`No stored share offering was filed in the last ${OFFERING_BACK_DAYS} days.`}
      id="share-offerings"
      items={newestEventsFirst(state.data.items)}
      reply={state.data}
      runs={runs}
      scope={`${OFFERING_SCOPE} This is not a market-wide list.`}
      title={`Share offerings filed, last ${OFFERING_BACK_DAYS} days`}
    />
  );
};

/** The "Fed and SEC catalysts" section of /markets. */
export const MarketCatalysts = (props: CatalystPanelProps) => (
  <section
    aria-labelledby="openbb-catalysts"
    className="space-y-4"
    data-openbb="catalysts"
  >
    <h2 className="font-semibold text-lg" id="openbb-catalysts">
      Fed and SEC catalysts
    </h2>
    <div className="grid gap-6">
      <FomcPanels gateway={props.gateway} runs={props.runs} />
      <LockupPanel {...props} />
      <OfferingPanel {...props} />
    </div>
  </section>
);

// ── /stock/[symbol] filings tab ─────────────────────────────────────────────

type SymbolPanelProps = Readonly<{
  gateway: OpenbbGateway;
  runs: OpenbbRuns;
  symbol: string;
}>;

const ScoreBadge = ({ view }: Readonly<{ view: ScoreView }>) => (
  <StatusBadge status={view.tone}>{view.text}</StatusBadge>
);

const RedFlagsBlock = ({
  data,
  form,
  runs,
}: Readonly<{
  data: OpenbbSecForensicDiffOutput;
  form: ForensicForm;
  runs: OpenbbRuns;
}>) => {
  const { currentFiling, previousFiling, redFlags, sectionDiffs } = data;
  return (
    <Block
      date={currentFiling?.filedOn ?? null}
      id={`red-flags-${form.toLowerCase()}`}
      notices={[
        blockedNotice(runs, "sec-forensic-filings", currentFiling !== null),
        currentFiling === null
          ? null
          : missingSectionsText(data.missingSections),
      ]}
      title={`${form} red flags`}
    >
      {currentFiling === null ? (
        <p className="p-4 text-muted-foreground text-sm" data-empty="">
          No {form} of {data.symbol} is stored. The SEC collector reads the
          tracked stocks only.
        </p>
      ) : (
        <>
          <Facts
            rows={[
              [
                "Risk score",
                <ScoreBadge
                  key="score"
                  view={scoreView(data.forensicRiskScore, data.severity)}
                />,
              ],
              [
                "Filings",
                <span className="flex flex-wrap gap-x-4" key="filings">
                  <SourceLink href={currentFiling.sourceUrl}>
                    {`Filed ${currentFiling.filedOn}`}
                  </SourceLink>
                  {previousFiling === null ? (
                    <span className="inline-flex min-h-11 items-center">
                      No earlier {form} to compare
                    </span>
                  ) : (
                    <SourceLink href={previousFiling.sourceUrl}>
                      {`Compared with ${previousFiling.filedOn}`}
                    </SourceLink>
                  )}
                </span>,
              ],
            ]}
          />
          {redFlags.length === 0 ? (
            <p className="border-t p-4 text-sm" data-no-flags="">
              No red flag found in the sections read.
            </p>
          ) : (
            <ul className="divide-y border-y" data-red-flags="">
              {redFlags.map((flag) => {
                const [label, tone] = FLAG_BADGES[flag.severity];
                return (
                  <li
                    className="flex items-start gap-3 px-4 py-2.5 text-sm"
                    key={flag.code}
                  >
                    <StatusBadge status={tone}>{label}</StatusBadge>
                    <span className="min-w-0 flex-1 break-words">
                      {flagText(flag)}
                    </span>
                  </li>
                );
              })}
            </ul>
          )}
          <DataTable
            caption={`${form} section changes`}
            columns={[
              ["Section", (row) => SECTION_LABELS[row.sectionKey]],
              [
                "Length",
                (row) =>
                  wordCountText(
                    row.currentWordCount,
                    row.wordCountDelta,
                    row.wordGrowthPct
                  ),
              ],
              ["Sentences", sentenceChangeText],
            ]}
            rowKey={(row) => row.sectionKey}
            rows={sectionDiffs}
          />
          {sectionDiffs.filter(hasSentenceChanges).map((section) => (
            <details className="border-t" key={section.sectionKey}>
              <summary className="min-h-11 cursor-pointer px-4 py-3 font-medium text-sm">
                {`Changed sentences: ${SECTION_LABELS[section.sectionKey]}`}
              </summary>
              <SentenceChanges change={section} />
            </details>
          ))}
        </>
      )}
      <JobNote
        hasRows={currentFiling !== null}
        job="sec-forensic-filings"
        runs={runs}
      />
    </Block>
  );
};

const RedFlagPanels = ({ gateway, runs, symbol }: SymbolPanelProps) => {
  const annual = useLoad(() => gateway.secForensicDiff(symbol, "10-K"), symbol);
  const quarterly = useLoad(
    () => gateway.secForensicDiff(symbol, "10-Q"),
    symbol
  );
  // Both replies carry the same accounting checks: they come from the XBRL facts, not from a form.
  const checks = [annual, quarterly].flatMap((state) =>
    state.type === "ready" ? [state.data.quantitativeChecks] : []
  )[0];
  return (
    <>
      <div className="grid items-start gap-6 xl:grid-cols-2">
        {annual.type === "ready" ? (
          <RedFlagsBlock data={annual.data} form="10-K" runs={runs} />
        ) : (
          <LoadStatus state={annual} what={`${symbol} 10-K red flags`} />
        )}
        {quarterly.type === "ready" ? (
          <RedFlagsBlock data={quarterly.data} form="10-Q" runs={runs} />
        ) : (
          <LoadStatus state={quarterly} what={`${symbol} 10-Q red flags`} />
        )}
      </div>
      {checks === undefined ? null : (
        <Block
          date={checks.periodEnd}
          id="accounting-checks"
          title="Accounting checks (XBRL)"
        >
          {checks.periodEnd === null ? (
            <p className="p-4 text-muted-foreground text-sm" data-empty="">
              No XBRL fundamentals of {symbol} are stored.
            </p>
          ) : (
            <Facts rows={accountingRows(checks)} />
          )}
        </Block>
      )}
    </>
  );
};

const SqueezeBlock = ({
  data,
}: Readonly<{ data: OpenbbShortSqueezeDilutionOutput }>) => (
  <Block
    description={`Scored on ${data.asOfDate} from the stored rows`}
    id="squeeze-dilution"
    title="Short squeeze and dilution"
  >
    <Facts
      rows={[
        [
          "Squeeze score",
          <ScoreBadge
            key="squeeze"
            view={scoreView(data.squeezeScore, data.squeezeBand)}
          />,
        ],
        [
          "Dilution score",
          <ScoreBadge
            key="dilution"
            view={scoreView(data.dilutionScore, data.dilutionBand)}
          />,
        ],
        ["Combined", QUADRANT_LABELS[data.quadrant]],
        ["Data", signalsText(data)],
      ]}
    />
    <DataTable
      caption="Score factors"
      columns={[
        ["Factor", (row) => factorLabel(row.code)],
        [
          "Score",
          (row) => (row.dimension === "squeeze" ? "Squeeze" : "Dilution"),
        ],
        ["Points", (row) => `${row.points} of ${row.maxPoints}`],
        ["Evidence", (row) => row.detail],
      ]}
      empty="No squeeze or dilution signal stored for this symbol."
      minWidth="44rem"
      rowKey={(row) => row.code}
      rows={data.factors}
    />
    <Note>
      {`${OFFERING_SCOPE} For other stocks, 0 points for shelf and ATM filings does not mean that none were filed.`}
    </Note>
    <Note>{data.noSharesNote}</Note>
  </Block>
);

const SqueezePanel = ({ gateway, symbol }: Omit<SymbolPanelProps, "runs">) => {
  const state = useLoad(() => gateway.shortSqueezeDilution(symbol), symbol);
  return state.type === "ready" ? (
    <SqueezeBlock data={state.data} />
  ) : (
    <LoadStatus state={state} what={`${symbol} squeeze and dilution score`} />
  );
};

const SymbolEventsPanel = ({
  gateway,
  now,
  runs,
  symbol,
}: SymbolPanelProps & Readonly<{ now: () => Date }>) => {
  const state = useLoad(
    () =>
      gateway.ipoLockupCalendar({
        fromDate: nyDate(now(), -SYMBOL_EVENT_BACK_DAYS),
        symbol,
      }),
    symbol
  );
  if (state.type !== "ready")
    return (
      <LoadStatus state={state} what={`${symbol} lockups and offerings`} />
    );
  return (
    <CalendarBlock
      caption="Lockups and share offerings"
      columns={SYMBOL_EVENT_COLUMNS}
      empty={`No lockup or share offering of ${symbol} is stored for the last ${SYMBOL_EVENT_BACK_DAYS} days.`}
      id="symbol-offerings"
      items={newestEventsFirst(state.data.items)}
      reply={state.data}
      runs={runs}
      scope={`${OFFERING_SCOPE} For other stocks it reads recent IPO prospectuses.`}
      title="Lockups and share offerings"
    />
  );
};

/** Red flags, squeeze and dilution score, and share events of one symbol. */
export const StockCatalysts = ({
  gateway,
  now,
  runs,
  symbol,
}: SymbolPanelProps & Readonly<{ now: () => Date }>) => (
  <section
    aria-label={`${symbol} red flags and dilution`}
    className="space-y-6"
    data-openbb="stock-catalysts"
  >
    <SqueezePanel gateway={gateway} symbol={symbol} />
    <RedFlagPanels gateway={gateway} runs={runs} symbol={symbol} />
    <SymbolEventsPanel
      gateway={gateway}
      now={now}
      runs={runs}
      symbol={symbol}
    />
  </section>
);
