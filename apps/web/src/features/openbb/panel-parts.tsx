"use client";

import {
  Button,
  Panel,
  Table,
  TableBody,
  TableCaption,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
  TableScroll,
} from "@darkfactory/ui";
import { type ReactNode, useEffect, useState } from "react";

import { describeApiFailure } from "../../components/portal/api-failure.ts";
import { localClock } from "../../components/portal/portfolio-monitor-model.ts";
import { OPENBB_REQUEST_TIMEOUT_MS } from "./gateway.ts";
import { NOT_COLLECTED } from "./view-model.ts";

// Shared parts of the OpenBB panels: one request with its loading, no-answer and error states, the
// titled block with its as-of date and job notices, and the data table.

export type Load<T> =
  | Readonly<{ type: "loading" }>
  | Readonly<{ type: "no-answer"; startedAt: number; retry: () => void }>
  | Readonly<{ type: "error"; message: string }>
  | Readonly<{ type: "ready"; data: T }>;

/**
 * Runs `load` once per key and once more per Retry; a newer key or unmount drops an older answer.
 * After OPENBB_REQUEST_TIMEOUT_MS without an answer the state is "no-answer"; an answer that
 * arrives later still replaces it.
 */
export const useLoad = <T,>(load: () => Promise<T>, key: string): Load<T> => {
  const [state, setState] = useState<Load<T>>({ type: "loading" });
  const [attempt, setAttempt] = useState(0);
  // `key` names the request; `load` is rebuilt every render, so it is not a dependency.
  useEffect(() => {
    let active = true;
    const startedAt = Date.now();
    setState({ type: "loading" });
    // The cleanup and both answers clear this timer, so it only runs for a live, open request.
    const deadline = window.setTimeout(
      () =>
        setState({
          retry: () => setAttempt(attempt + 1),
          startedAt,
          type: "no-answer",
        }),
      OPENBB_REQUEST_TIMEOUT_MS
    );
    load().then(
      (data) => {
        window.clearTimeout(deadline);
        if (active) setState({ data, type: "ready" });
      },
      (error: unknown) => {
        window.clearTimeout(deadline);
        if (!active) return;
        const failure = describeApiFailure(error);
        setState({
          message:
            failure.kind === "forbidden"
              ? failure.message
              : `${failure.code}: ${failure.message}`,
          type: "error",
        });
      }
    );
    return () => {
      active = false;
      window.clearTimeout(deadline);
    };
  }, [key, attempt]);
  return state;
};

export const LoadStatus = ({
  state,
  what,
}: Readonly<{
  state: Exclude<Load<unknown>, Readonly<{ type: "ready" }>>;
  what: string;
}>) => {
  if (state.type === "loading")
    return (
      <p aria-busy="true" className="text-muted-foreground text-sm">
        Loading {what}…
      </p>
    );
  if (state.type === "no-answer")
    return (
      <div className="space-y-2" data-openbb-no-answer="" role="alert">
        <p className="text-sm">
          {what} requested at {localClock(new Date(state.startedAt))} · no
          answer after {OPENBB_REQUEST_TIMEOUT_MS / 1000} s
        </p>
        <Button onClick={state.retry} size="sm" variant="outline">
          Retry
        </Button>
      </div>
    );
  return (
    <p className="text-sm" data-openbb-error="" role="alert">
      {what} unavailable. {state.message}
    </p>
  );
};

const AsOf = ({ date }: Readonly<{ date: string | null }>) => (
  <span className="text-xs" data-as-of="">
    {date === null ? NOT_COLLECTED : `As of ${date}`}
  </span>
);

export type Column<Row> = readonly [
  label: string,
  cell: (row: Row) => ReactNode,
];

export const DataTable = <Row,>({
  caption,
  columns,
  empty = NOT_COLLECTED,
  minWidth = "32rem",
  rows,
  rowKey,
}: Readonly<{
  caption: string;
  columns: readonly Column<Row>[];
  empty?: string;
  minWidth?: string;
  rows: readonly Row[];
  rowKey: (row: Row) => string;
}>) =>
  rows.length === 0 ? (
    <p className="p-4 text-muted-foreground text-sm" data-empty="">
      {empty}
    </p>
  ) : (
    <TableScroll label={caption} minWidth={minWidth}>
      <Table className="text-sm">
        <TableCaption className="sr-only">{caption}</TableCaption>
        <TableHeader>
          <TableRow>
            {columns.map(([label]) => (
              <TableHead key={label} scope="col">
                {label}
              </TableHead>
            ))}
          </TableRow>
        </TableHeader>
        <TableBody>
          {rows.map((row) => (
            <TableRow key={rowKey(row)}>
              {columns.map(([label, cell]) => (
                <TableCell className="tabular-nums" key={label}>
                  {cell(row)}
                </TableCell>
              ))}
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </TableScroll>
  );

export const Block = ({
  children,
  date = null,
  description = <AsOf date={date} />,
  id,
  notices = [],
  title,
}: Readonly<{
  children: ReactNode;
  date?: string | null;
  /** Replaces the as-of date when no single day dates the rows. */
  description?: ReactNode;
  id: string;
  /** State of the panel's ingest job (blocked upstream, second source); null entries are left out. */
  notices?: readonly (string | null)[];
  title: string;
}>) => (
  <Panel
    data-openbb-block={id}
    description={<span className="text-xs">{description}</span>}
    flush
    headingId={`openbb-${id}`}
    title={title}
  >
    {notices
      .filter((notice) => notice !== null)
      .map((notice) => (
        <p
          className="border-b px-4 py-3 text-sm"
          data-openbb-notice=""
          key={notice}
          role="status"
        >
          {notice}
        </p>
      ))}
    {children}
  </Panel>
);
