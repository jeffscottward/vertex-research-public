"use client";

import { Button } from "@darkfactory/ui";
import { type ReactNode, useEffect, useRef, useState } from "react";

import { formatAge } from "../flow/format.ts";
import { type Load, LoadStatus, useLoad } from "../openbb/panel-parts.tsx";
import { loadFinviz } from "./finviz-client.ts";

// One Finviz page on the screen: it reads, shows the source and the read time above the content, keeps
// the last answer while a new read runs, and offers "Try again" for an old copy or a failure.
// Used by: the Finviz tab of /stock/<SYMBOL> and /finviz.

/** The fields that every Finviz answer has. */
export type FinvizAnswer = Readonly<{
  fetchedAt: string;
  sourceLabel: string;
  staleReason: string | null;
  url: string;
}>;

/** What the "Try again" row says, or null when there is nothing to read again. */
const againText = (
  state: Load<unknown>,
  staleReason: string | null,
  attempt: number
): string | null => {
  if (state.type === "error")
    return attempt === 0
      ? "There is no Finviz data to show."
      : `The last read failed. ${state.message}`;
  if (state.type === "ready")
    return staleReason === null ? null : `${staleReason}.`;
  if (attempt === 0) return null;
  return state.type === "loading" ? "Reading again…" : "No answer yet.";
};

/** One row for each later read, so the button and the page below it keep their place. */
const ReadAgain = ({
  attempt,
  hasCopy,
  onRetry,
  staleReason,
  state,
}: Readonly<{
  attempt: number;
  hasCopy: boolean;
  onRetry: () => void;
  staleReason: string | null;
  state: Load<unknown>;
}>) => {
  const text = againText(state, staleReason, attempt);
  if (text === null) return null;
  return (
    <div
      className="flex min-h-14 flex-wrap items-center gap-3 rounded-md border border-border px-4 py-2 text-sm"
      data-finviz-again=""
      role="status"
    >
      <p>
        {hasCopy ? "This is an old copy. " : ""}
        {text}
      </p>
      <Button
        aria-disabled={state.type === "loading"}
        className="aria-disabled:cursor-not-allowed aria-disabled:opacity-50"
        onClick={state.type === "loading" ? undefined : onRetry}
        size="sm"
        variant="outline"
      >
        Try again
      </Button>
    </div>
  );
};

const SourceLine = ({ data }: Readonly<{ data: FinvizAnswer }>) => {
  const readAt = new Date(data.fetchedAt);
  const seconds = Math.max(
    0,
    Math.floor((Date.now() - readAt.getTime()) / 1000)
  );
  return (
    <p className="text-muted-foreground text-sm" data-finviz-source="">
      Source: {data.sourceLabel} · read{" "}
      <time dateTime={data.fetchedAt}>
        {readAt.toUTCString().slice(5, 22)} UTC
      </time>{" "}
      ({formatAge(seconds)} ago) · Research only ·{" "}
      <a
        className="inline-flex min-h-11 items-center underline underline-offset-4 hover:text-foreground"
        href={data.url}
        rel="noreferrer"
        target="_blank"
      >
        Open on Finviz ↗
      </a>
    </p>
  );
};

/** Reads once for each `name`, and again on request. */
export const FinvizRead = <T extends FinvizAnswer>({
  children,
  name,
  read,
  what,
}: Readonly<{
  children: (answer: T) => ReactNode;
  /** The page that `read` reads. A parent that changes it also changes the key. */
  name: string;
  read: () => Promise<T>;
  /** The content as the status lines name it: "Finviz data for ACME". */
  what: string;
}>) => {
  const [attempt, setAttempt] = useState(0);
  // The last answer stays on the page while a new one loads or fails.
  const [shown, setShown] = useState<T | null>(null);
  const request = useRef<AbortController | null>(null);
  useEffect(() => () => request.current?.abort(), []);
  const state = useLoad(async () => {
    request.current?.abort();
    const current = new AbortController();
    request.current = current;
    const data = await loadFinviz(read, current.signal);
    // useLoad drops a late answer of an older read; the copy on the page must not take it either.
    if (!current.signal.aborted) setShown(data);
    return data;
  }, `${name}:${attempt}`);
  return (
    <>
      {/* The first read has its own state line; later ones keep the "Try again" row in place. */}
      {attempt === 0 && state.type !== "ready" ? (
        <LoadStatus state={state} what={what} />
      ) : null}
      {shown === null ? null : <SourceLine data={shown} />}
      <ReadAgain
        attempt={attempt}
        hasCopy={shown !== null}
        onRetry={() => setAttempt(attempt + 1)}
        staleReason={shown?.staleReason ?? null}
        state={state}
      />
      {shown === null ? null : children(shown)}
    </>
  );
};
