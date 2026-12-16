"use client";

import {
  RESEARCH_PAPER_STAGE_VALUES,
  RESEARCH_PAPER_VERDICT_VALUES,
  type ResearchPaperOutput,
  type ResearchPaperStageValue,
  type ResearchPaperVerdictValue,
} from "@darkfactory/api";
import {
  Button,
  Input,
  PageHeader,
  Panel,
  StatusBadge,
  Table,
  TableBody,
  TableCaption,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
  TableScroll,
} from "@darkfactory/ui";
import { ChevronDown, Download, Pencil, Plus } from "lucide-react";
import { useEffect, useRef, useState } from "react";

import {
  createBrowserPapersGateway,
  describeAgentOpsFailure,
  formatMetrics,
  formatTimestamp,
  InfoGlyph,
  isOperatorAccessDenied,
  labelFor,
  metricsToText,
  OperatorAccessRequired,
  type PapersGateway,
  parseMetricsText,
  STAGE_LABELS,
  upsertById,
} from "./agent-ops-client.tsx";
import { utcTime } from "./owner-market-notes-model.ts";
import {
  SegmentedPills,
  TerminalDrawer,
  TerminalSplitPane,
} from "./terminal-controls.tsx";

export interface PapersWorkspaceProps {
  readonly gateway?: PapersGateway;
  // Stage filter from ?status=; anything that is not a stage shows every paper.
  readonly initialStatus?: string | null;
}

// Rows per table page; longer libraries page with Previous / Next.
export const PAPERS_PAGE_SIZE = 25;

const PDF_REASON_CODE = /No PDF retained \(([a-z][a-z0-9]*(?:_[a-z0-9]+)+)\)/g;

/** Prints stored PDF retention reason codes (such as no_free_copy) as plain words. */
const formatPaperNotes = (notes: string): string =>
  notes.replace(
    PDF_REASON_CODE,
    (_match, code: string) => `No PDF retained (${code.replaceAll("_", " ")})`
  );
const isStage = (value: string | null): value is ResearchPaperStageValue =>
  (RESEARCH_PAPER_STAGE_VALUES as readonly string[]).includes(value ?? "");

// Mirrors the stage filter into ?status= without a navigation.
const writeStatusParam = (stage: ResearchPaperStageValue | null): void => {
  const url = new URL(window.location.href);
  if (stage === null) url.searchParams.delete("status");
  else url.searchParams.set("status", stage);
  window.history.replaceState(window.history.state, "", url);
};

type ListState =
  | Readonly<{ type: "loading" }>
  | Readonly<{ type: "ready"; papers: ResearchPaperOutput[] }>
  // at: failure time (ISO), shown in the header badge and next to the message.
  | Readonly<{ type: "error"; message: string; at: string }>
  | Readonly<{ type: "forbidden" }>;

type Draft = Readonly<{
  id: string;
  stage: ResearchPaperStageValue;
  verdict: ResearchPaperVerdictValue;
  blockers: string;
  notes: string;
  reported: string;
  reproduced: string;
}>;

const areaClass =
  "min-h-20 w-full rounded-md border border-border bg-background p-2 text-xs";

const blankToNull = (value: string): string | null => {
  const trimmed = value.trim();
  return trimmed === "" ? null : trimmed;
};

const PapersPager = ({
  onPage,
  page,
  shown,
  total,
}: Readonly<{
  onPage: (page: number) => void;
  page: number;
  shown: number;
  total: number;
}>) => {
  if (total <= PAPERS_PAGE_SIZE) return null;
  const first = page * PAPERS_PAGE_SIZE;
  return (
    <nav
      aria-label="Papers pages"
      className="flex items-center justify-between gap-2 border-t px-4 py-2 text-xs"
    >
      <span data-testid="papers-page-range">
        {first + 1}–{first + shown} of {total}
      </span>
      <span className="inline-flex gap-1">
        <Button
          disabled={page === 0}
          onClick={() => onPage(page - 1)}
          type="button"
          variant="secondary"
        >
          Previous
        </Button>
        <Button
          disabled={first + shown >= total}
          onClick={() => onPage(page + 1)}
          type="button"
          variant="secondary"
        >
          Next
        </Button>
      </span>
    </nav>
  );
};

// The forbidden state has no badge: the page shows the operator notice instead.
const statusText = (
  state: Exclude<ListState, { type: "forbidden" }>
): string => {
  if (state.type === "loading") return "Loading";
  if (state.type === "error") return `Load failed ${utcTime(state.at)}`;
  const count = state.papers.length;
  return `${count} ${count === 1 ? "paper" : "papers"}`;
};

export const PapersWorkspace = ({
  gateway: suppliedGateway,
  initialStatus = null,
}: PapersWorkspaceProps) => {
  const [gateway] = useState(
    () => suppliedGateway ?? createBrowserPapersGateway()
  );
  const [state, setState] = useState<ListState>({ type: "loading" });
  const [title, setTitle] = useState("");
  const [url, setUrl] = useState("");
  const [arxiv, setArxiv] = useState("");
  const [draft, setDraft] = useState<Draft | null>(null);
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState("");
  const [manualOpen, setManualOpen] = useState(false);
  const [addDrawerOpen, setAddDrawerOpen] = useState(false);
  const [selectedPaperId, setSelectedPaperId] = useState<string | null>(null);
  const [stageFilter, setStageFilter] =
    useState<ResearchPaperStageValue | null>(
      isStage(initialStatus) ? initialStatus : null
    );
  const [page, setPage] = useState(0);
  const [reload, setReload] = useState(0);
  const titleRef = useRef<HTMLInputElement>(null);

  // A list load that settles after unmount is ignored: its page is gone.
  useEffect(() => {
    let active = true;
    const load = async () => {
      try {
        const papers = await gateway.list();
        if (active) setState({ papers, type: "ready" });
      } catch (error) {
        if (active)
          setState(
            isOperatorAccessDenied(error)
              ? { type: "forbidden" }
              : {
                  at: new Date().toISOString(),
                  message: describeAgentOpsFailure(error),
                  type: "error",
                }
          );
      }
    };
    void load();
    return () => {
      active = false;
    };
  }, [gateway, reload]);

  const retry = (): void => {
    setState({ type: "loading" });
    setReload((count) => count + 1);
  };

  const replace = (paper: ResearchPaperOutput): void => {
    setState((current) =>
      current.type === "ready"
        ? {
            papers: current.papers.some((row) => row.id === paper.id)
              ? upsertById(current.papers, paper)
              : [...current.papers, paper],
            type: "ready",
          }
        : current
    );
  };

  const add = async (): Promise<void> => {
    if (title.trim() === "") {
      setFeedback("Title is required.");
      return;
    }
    setBusy(true);
    try {
      const paper = await gateway.add({ sourceUrl: blankToNull(url), title });
      replace(paper);
      setTitle("");
      setUrl("");
      setFeedback(`Added ${paper.title}`);
    } catch (error) {
      setFeedback(describeAgentOpsFailure(error));
    } finally {
      setBusy(false);
    }
  };

  const addArxiv = async (): Promise<void> => {
    if (arxiv.trim() === "") {
      setFeedback("arXiv ID or URL is required.");
      return;
    }
    setBusy(true);
    try {
      const result = await gateway.addFromArxiv(arxiv.trim());
      replace(result.paper);
      setArxiv("");
      setFeedback(
        result.created
          ? `Added ${result.paper.identifier ?? result.paper.title} from the arXiv API`
          : `Already listed: ${result.paper.identifier ?? result.paper.title}`
      );
    } catch (error) {
      setFeedback(describeAgentOpsFailure(error));
    } finally {
      setBusy(false);
    }
  };

  const save = async (current: Draft): Promise<void> => {
    const reportedMetrics = parseMetricsText(current.reported);
    const reproducedMetrics = parseMetricsText(current.reproduced);
    if (
      typeof reportedMetrics === "string" ||
      typeof reproducedMetrics === "string"
    ) {
      setFeedback(
        typeof reportedMetrics === "string"
          ? reportedMetrics
          : String(reproducedMetrics)
      );
      return;
    }
    setBusy(true);
    try {
      const paper = await gateway.update({
        blockers: blankToNull(current.blockers),
        id: current.id,
        notes: blankToNull(current.notes),
        reportedMetrics,
        reproducedMetrics,
        stage: current.stage,
        verdict: current.verdict,
      });
      replace(paper);
      setDraft(null);
      setFeedback(`Saved ${paper.title}`);
    } catch (error) {
      setFeedback(describeAgentOpsFailure(error));
    } finally {
      setBusy(false);
    }
  };

  const edit = (paper: ResearchPaperOutput): void => {
    setDraft({
      blockers: paper.blockers ?? "",
      id: paper.id,
      notes: paper.notes ?? "",
      reported: metricsToText(paper.reportedMetrics),
      reproduced: metricsToText(paper.reproducedMetrics),
      stage: paper.stage,
      verdict: paper.verdict,
    });
  };

  const openManual = (): void => {
    setAddDrawerOpen(true);
    setManualOpen(true);
    // Focus after the form renders.
    queueMicrotask(() => titleRef.current?.focus());
  };

  const changeStage = (value: string): void => {
    const next = isStage(value) ? value : null;
    setStageFilter(next);
    setPage(0);
    writeStatusParam(next);
  };

  const header = (
    <PageHeader
      actions={
        state.type === "forbidden" ? undefined : (
          <Button onClick={openManual} type="button">
            <Plus aria-hidden="true" className="size-4" />
            Add paper
          </Button>
        )
      }
      status={
        state.type === "forbidden" ? undefined : (
          <StatusBadge
            data-testid="papers-status"
            status={state.type === "error" ? "destructive" : "neutral"}
          >
            {statusText(state)}
          </StatusBadge>
        )
      }
      title="Papers"
    />
  );

  if (state.type === "forbidden")
    return (
      <div className="space-y-6">
        {header}
        <OperatorAccessRequired feature="papers" />
      </div>
    );

  const filtered =
    state.type === "ready"
      ? state.papers.filter(
          (paper) => stageFilter === null || paper.stage === stageFilter
        )
      : [];
  const pageCount = Math.max(1, Math.ceil(filtered.length / PAPERS_PAGE_SIZE));
  const currentPage = Math.min(page, pageCount - 1);
  const pageRows = filtered.slice(
    currentPage * PAPERS_PAGE_SIZE,
    (currentPage + 1) * PAPERS_PAGE_SIZE
  );

  const activePaper =
    pageRows.find((paper) => paper.id === selectedPaperId) ?? pageRows[0];

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-0 flex-1">{header}</div>
        <Button onClick={() => setAddDrawerOpen(true)} type="button">
          <Plus aria-hidden="true" className="size-4" />+ Add arXiv / Paper
        </Button>
      </div>
      <TerminalDrawer
        description="Import from official arXiv API (sets stage to Ingested) or enter SSRN/DOI metadata manually."
        onClose={() => setAddDrawerOpen(false)}
        open={addDrawerOpen}
        title="Add from arXiv"
      >
        <div className="space-y-4">
          <div className="space-y-2">
            <label className="block text-xs">
              arXiv ID or URL
              <Input
                aria-label="arXiv ID or URL"
                maxLength={300}
                onChange={(event) => setArxiv(event.target.value)}
                placeholder="2402.05272 or https://arxiv.org/abs/2402.05272v3"
                value={arxiv}
              />
            </label>
            <Button
              className="w-full"
              disabled={busy}
              onClick={() => void addArxiv()}
              type="button"
            >
              <Download aria-hidden="true" className="size-4" />
              Add from arXiv
            </Button>
          </div>
          <div className="border-border border-t pt-3">
            <Button
              aria-controls="papers-manual-entry"
              aria-expanded={manualOpen}
              onClick={() => setManualOpen((open) => !open)}
              type="button"
              variant="ghost"
            >
              <ChevronDown
                aria-hidden="true"
                className={manualOpen ? "size-4 rotate-180" : "size-4"}
              />
              Add paper manually
            </Button>
            {manualOpen ? (
              <section
                aria-labelledby="papers-add-heading"
                className="mt-3 space-y-3"
                id="papers-manual-entry"
              >
                <h3 className="font-medium text-sm" id="papers-add-heading">
                  Manual entry
                  <InfoGlyph text="Title is required. URL is optional (http or https). Use this form for SSRN, DOI and other sources." />
                </h3>
                <label className="block text-xs">
                  Title
                  <Input
                    aria-label="Paper title"
                    maxLength={300}
                    onChange={(event) => setTitle(event.target.value)}
                    ref={titleRef}
                    value={title}
                  />
                </label>
                <label className="block text-xs">
                  Source URL (optional)
                  <Input
                    inputMode="url"
                    maxLength={2000}
                    onChange={(event) => setUrl(event.target.value)}
                    value={url}
                  />
                </label>
                <Button
                  className="w-full"
                  disabled={busy}
                  onClick={() => void add()}
                  type="button"
                >
                  <Plus aria-hidden="true" className="size-4" />
                  Save paper
                </Button>
              </section>
            ) : null}
          </div>
        </div>
      </TerminalDrawer>
      <div aria-live="polite" className="min-h-5 text-sm" role="status">
        {feedback}
      </div>
      <Panel
        actions={
          <SegmentedPills
            ariaLabel="Filter by stage"
            onChange={changeStage}
            options={[
              {
                count: state.type === "ready" ? state.papers.length : undefined,
                label: "All stages",
                value: "",
              },
              ...RESEARCH_PAPER_STAGE_VALUES.map((stage) => ({
                label: labelFor(STAGE_LABELS, stage),
                value: stage,
              })),
            ]}
            value={stageFilter ?? ""}
          />
        }
        flush
        headingId="papers-library-heading"
        title="Library"
      >
        {state.type === "loading" ? (
          <p aria-busy="true" className="p-4 text-muted-foreground text-sm">
            Loading papers…
          </p>
        ) : state.type === "error" ? (
          <div className="space-y-2 p-4" role="alert">
            <p className="text-sm">
              Papers did not load at {utcTime(state.at)}: {state.message}
            </p>
            <Button onClick={retry} type="button" variant="secondary">
              Retry
            </Button>
          </div>
        ) : state.papers.length === 0 ? (
          <p className="p-4 text-muted-foreground text-sm">
            No papers. Add one above, or apply migration 0015 to load the four
            seeded references.
          </p>
        ) : activePaper === undefined ? (
          <p className="p-4 text-muted-foreground text-sm">
            No papers at this stage.
          </p>
        ) : (
          <>
            <TerminalSplitPane
              className="rounded-none border-0"
              detail={
                <div className="space-y-3" data-slot="paper-dossier">
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <h3 className="font-semibold text-sm">
                        Paper Dossier · Blockers &amp; Audit
                      </h3>
                      <p className="mt-0.5 truncate text-muted-foreground text-xs">
                        {activePaper.title}
                      </p>
                    </div>
                    <Button
                      aria-label={`Edit dossier ${activePaper.title}`}
                      onClick={() => edit(activePaper)}
                      size="sm"
                      type="button"
                      variant="outline"
                    >
                      <Pencil aria-hidden="true" className="size-3.5" />
                      Edit
                    </Button>
                  </div>
                  <div className="rounded-lg border border-border bg-card p-3">
                    <p className="font-medium text-muted-foreground text-xs">
                      Summary &amp; Notes
                    </p>
                    <p className="mt-1 text-sm leading-relaxed">
                      {activePaper.notes === null
                        ? "No summary notes recorded."
                        : formatPaperNotes(activePaper.notes)}
                    </p>
                  </div>
                  <div className="rounded-lg border border-warning-border/40 bg-card p-3">
                    <p className="font-medium text-warning-foreground text-xs">
                      Reproduction Blockers
                    </p>
                    <p className="mt-1 whitespace-pre-wrap text-sm leading-relaxed">
                      {activePaper.blockers ?? "No blockers recorded"}
                    </p>
                  </div>
                </div>
              }
              main={
                <TableScroll label="Research papers table" minWidth="48rem">
                  <Table className="w-full text-sm" data-click-private="">
                    <TableCaption className="sr-only">
                      Research papers
                    </TableCaption>
                    <TableHeader>
                      <TableRow className="border-border border-b text-left text-muted-foreground text-xs">
                        <TableHead
                          className="whitespace-normal text-muted-foreground"
                          scope="col"
                        >
                          Paper
                        </TableHead>
                        <TableHead
                          className="whitespace-normal text-muted-foreground"
                          scope="col"
                        >
                          Stage
                          <InfoGlyph text="Queued → ingested → spec extracted → implemented → backtested → forward tested → verdict." />
                        </TableHead>
                        <TableHead
                          className="whitespace-normal text-muted-foreground"
                          scope="col"
                        >
                          Verdict
                          <InfoGlyph text="Pending until a reproduced backtest and forward test exist." />
                        </TableHead>
                        <TableHead
                          className="whitespace-normal text-muted-foreground"
                          scope="col"
                        >
                          Reported / reproduced
                          <InfoGlyph text="Reported: values claimed by the source, unverified. Reproduced: values from our own runs." />
                        </TableHead>
                        <TableHead
                          className="whitespace-normal text-muted-foreground"
                          scope="col"
                        >
                          Updated (UTC)
                        </TableHead>
                        <TableHead
                          className="whitespace-normal text-muted-foreground"
                          scope="col"
                        >
                          <span className="sr-only">Actions</span>
                        </TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {pageRows.map((paper) => {
                        const editingDraft =
                          draft !== null && draft.id === paper.id
                            ? draft
                            : null;
                        const selected = activePaper.id === paper.id;
                        return (
                          <TableRow
                            className={
                              selected
                                ? "border-border border-b bg-[var(--vx-viz-gold-accent)]/10 [&>td]:align-top [&>th]:align-top"
                                : "border-border border-b hover:bg-muted/40 [&>td]:align-top [&>th]:align-top"
                            }
                            data-paper-id={paper.id}
                            data-selected={String(selected)}
                            key={paper.id}
                          >
                            <TableHead
                              className="h-auto min-w-72 max-w-md whitespace-normal py-1 font-normal"
                              scope="row"
                            >
                              {paper.sourceUrl === null ? (
                                paper.title
                              ) : (
                                <a
                                  className="underline underline-offset-2"
                                  href={paper.sourceUrl}
                                  rel="noreferrer noopener"
                                  target="_blank"
                                >
                                  {paper.title}
                                </a>
                              )}
                              <div className="text-muted-foreground text-xs">
                                {[
                                  paper.kind === "article" ? "Article" : null,
                                  paper.authors,
                                  paper.year === null
                                    ? null
                                    : String(paper.year),
                                  paper.identifier,
                                ]
                                  .filter((part) => part !== null)
                                  .join(" · ")}
                              </div>
                              {editingDraft ? (
                                <textarea
                                  aria-label={`${paper.title} notes`}
                                  className={areaClass}
                                  maxLength={4000}
                                  onChange={(event) =>
                                    setDraft({
                                      ...editingDraft,
                                      notes: event.target.value,
                                    })
                                  }
                                  placeholder="Notes"
                                  value={editingDraft.notes}
                                />
                              ) : paper.notes === null ? null : (
                                <p className="mt-1 text-xs">
                                  {formatPaperNotes(paper.notes)}
                                </p>
                              )}
                            </TableHead>
                            <TableCell
                              className="whitespace-normal py-1"
                              data-stage={paper.stage}
                            >
                              {editingDraft ? (
                                <SegmentedPills
                                  ariaLabel={`${paper.title} stage`}
                                  onChange={(stage) =>
                                    setDraft({ ...editingDraft, stage })
                                  }
                                  options={RESEARCH_PAPER_STAGE_VALUES.map(
                                    (stage) => ({
                                      label: labelFor(STAGE_LABELS, stage),
                                      value: stage,
                                    })
                                  )}
                                  value={editingDraft.stage}
                                />
                              ) : (
                                <span className="inline-flex rounded-full border border-border bg-muted/50 px-2 py-0.5 text-xs">
                                  {labelFor(STAGE_LABELS, paper.stage)}
                                </span>
                              )}
                            </TableCell>
                            <TableCell
                              className="whitespace-normal py-1"
                              data-verdict={paper.verdict}
                            >
                              {editingDraft ? (
                                <div className="space-y-2">
                                  <SegmentedPills
                                    ariaLabel={`${paper.title} verdict`}
                                    onChange={(verdict) =>
                                      setDraft({ ...editingDraft, verdict })
                                    }
                                    options={RESEARCH_PAPER_VERDICT_VALUES.map(
                                      (verdict) => ({
                                        label: verdict,
                                        value: verdict,
                                      })
                                    )}
                                    value={editingDraft.verdict}
                                  />
                                  <textarea
                                    aria-label={`${paper.title} blockers`}
                                    className={areaClass}
                                    maxLength={4000}
                                    onChange={(event) =>
                                      setDraft({
                                        ...editingDraft,
                                        blockers: event.target.value,
                                      })
                                    }
                                    placeholder="Reproduction blockers"
                                    value={editingDraft.blockers}
                                  />
                                </div>
                              ) : (
                                <span className="inline-flex rounded-full border border-border bg-muted/50 px-2 py-0.5 text-xs">
                                  {paper.verdict}
                                </span>
                              )}
                            </TableCell>
                            <TableCell className="min-w-40 whitespace-normal py-1 font-mono text-xs">
                              {editingDraft ? (
                                <div className="space-y-1">
                                  <textarea
                                    aria-label={`${paper.title} reported metrics`}
                                    className={areaClass}
                                    onChange={(event) =>
                                      setDraft({
                                        ...editingDraft,
                                        reported: event.target.value,
                                      })
                                    }
                                    placeholder="sharpe=1.13"
                                    value={editingDraft.reported}
                                  />
                                  <textarea
                                    aria-label={`${paper.title} reproduced metrics`}
                                    className={areaClass}
                                    onChange={(event) =>
                                      setDraft({
                                        ...editingDraft,
                                        reproduced: event.target.value,
                                      })
                                    }
                                    placeholder="sharpe=0.9"
                                    value={editingDraft.reproduced}
                                  />
                                </div>
                              ) : (
                                <div>
                                  <div>
                                    R: {formatMetrics(paper.reportedMetrics)}
                                  </div>
                                  <div>
                                    P: {formatMetrics(paper.reproducedMetrics)}
                                  </div>
                                </div>
                              )}
                            </TableCell>
                            <TableCell className="whitespace-normal py-1 font-mono text-muted-foreground text-xs">
                              {formatTimestamp(paper.updatedAt)}
                            </TableCell>
                            <TableCell className="whitespace-normal py-1 text-right">
                              {editingDraft ? (
                                <span className="inline-flex gap-1">
                                  <Button
                                    disabled={busy}
                                    onClick={() => void save(editingDraft)}
                                    type="button"
                                  >
                                    Save
                                  </Button>
                                  <Button
                                    onClick={() => setDraft(null)}
                                    type="button"
                                    variant="secondary"
                                  >
                                    Cancel
                                  </Button>
                                </span>
                              ) : (
                                <span className="inline-flex gap-1">
                                  <Button
                                    aria-label={`Inspect ${paper.title}`}
                                    aria-pressed={selected}
                                    onClick={() => setSelectedPaperId(paper.id)}
                                    size="sm"
                                    type="button"
                                    variant={selected ? "secondary" : "ghost"}
                                  >
                                    Dossier
                                  </Button>
                                  <Button
                                    aria-label={`Edit ${paper.title}`}
                                    onClick={() => edit(paper)}
                                    type="button"
                                    variant="secondary"
                                  >
                                    <Pencil
                                      aria-hidden="true"
                                      className="size-4"
                                    />
                                    Edit
                                  </Button>
                                </span>
                              )}
                            </TableCell>
                          </TableRow>
                        );
                      })}
                    </TableBody>
                  </Table>
                </TableScroll>
              }
            />
            <PapersPager
              onPage={setPage}
              page={currentPage}
              shown={pageRows.length}
              total={filtered.length}
            />
          </>
        )}
      </Panel>
    </div>
  );
};
