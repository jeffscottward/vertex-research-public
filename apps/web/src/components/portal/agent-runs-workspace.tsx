"use client";

import {
  AGENT_TASK_KIND_VALUES,
  AGENT_TASK_STATUS_VALUES,
  type AgentTaskGetOutput,
  type AgentTaskKindValue,
  type AgentTaskOutput,
  type AgentTaskStatusValue,
} from "@darkfactory/api";
import {
  Badge,
  Button,
  Input,
  Table,
  TableBody,
  TableCaption,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@darkfactory/ui";
import { ChevronDown, ChevronRight, Plus, RotateCcw } from "lucide-react";
import { Fragment, useCallback, useEffect, useState } from "react";

import {
  InfoGlyph,
  OperatorAccessRequired,
  STATUS_LABELS,
  TASK_KIND_LABELS,
  createBrowserAgentOpsGateway,
  describeAgentOpsFailure,
  isOperatorAccessDenied,
  formatDuration,
  formatMetrics,
  labelledMetrics,
  formatTimestamp,
  labelFor,
  upsertById,
  type AgentOpsGateway,
} from "./agent-ops-client.tsx";
import {
  SegmentedControl,
  TerminalDrawer,
  TerminalSelect,
} from "./quant-controls.tsx";

export interface AgentRunsWorkspaceProps {
  readonly gateway?: AgentOpsGateway;
  readonly initialTaskId?: string | null;
}

type ListState =
  | Readonly<{ type: "loading" }>
  | Readonly<{ type: "ready"; tasks: AgentTaskOutput[] }>
  | Readonly<{ type: "error"; message: string }>
  | Readonly<{ type: "forbidden" }>;

type DetailState =
  | Readonly<{ type: "loading"; id: string }>
  | Readonly<{ type: "ready"; id: string; detail: AgentTaskGetOutput }>
  | Readonly<{ type: "error"; id: string; message: string }>;

type Draft = Readonly<{
  kind: AgentTaskKindValue;
  agent: string;
  title: string;
  summary: string;
}>;

const BLANK_DRAFT: Draft = {
  kind: "research",
  agent: "operator",
  title: "",
  summary: "",
};
const selectClass =
  "h-9 rounded-md border border-border bg-background px-2 text-sm";

const TaskDetail = ({ detail }: { readonly detail: AgentTaskGetOutput }) => {
  const metrics = labelledMetrics(detail.task.metrics);
  return (
    <div className="grid gap-4 py-2 md:grid-cols-3">
      <section aria-label="Task metrics" className="space-y-1">
        <h3 className="font-medium text-muted-foreground text-xs">Metrics</h3>
        {metrics.length === 0 ? (
          <p className="text-muted-foreground text-xs">No metrics reported.</p>
        ) : (
          <dl className="grid grid-cols-2 gap-x-3 font-mono text-xs">
            {metrics.map(([label, value], index) => {
              return (
                // Two stored keys can print as the same label, so the key holds the position.
                <Fragment key={`${index}:${label}`}>
                  <dt className="text-muted-foreground">{label}</dt>
                  <dd className="tabular-nums">{String(value)}</dd>
                </Fragment>
              );
            })}
          </dl>
        )}
      </section>
      <section aria-label="Task links" className="space-y-1">
        <h3 className="font-medium text-muted-foreground text-xs">Links</h3>
        {detail.task.links.length === 0 ? (
          <p className="text-muted-foreground text-xs">No links.</p>
        ) : (
          <ul className="space-y-1 text-xs" data-click-private="">
            {detail.task.links.map((link) => {
              return (
                <li key={`${link.label}-${link.url}`}>
                  <a
                    className="underline underline-offset-2"
                    href={link.url}
                    rel="noreferrer noopener"
                    target={link.url.startsWith("/") ? undefined : "_blank"}
                  >
                    {link.label}
                  </a>
                </li>
              );
            })}
          </ul>
        )}
        <p className="text-muted-foreground text-xs">
          Started {formatTimestamp(detail.task.startedAt, "not started")} ·
          finished {formatTimestamp(detail.task.finishedAt, "not finished")} ·
          created {formatTimestamp(detail.task.createdAt)}
        </p>
      </section>
      <section aria-label="Task events" className="space-y-1">
        <h3 className="font-medium text-muted-foreground text-xs">
          Events (newest first)
        </h3>
        {detail.events.length === 0 ? (
          <p className="text-muted-foreground text-xs">No events.</p>
        ) : (
          <ol className="max-h-64 space-y-1 overflow-y-auto text-xs">
            {detail.events.map((event) => {
              return (
                <li data-level={event.level} key={event.id}>
                  <span className="font-mono text-muted-foreground">
                    {formatTimestamp(event.at)}
                  </span>{" "}
                  <span className="font-mono">{event.level}</span>{" "}
                  {event.message}
                </li>
              );
            })}
          </ol>
        )}
      </section>
    </div>
  );
};

// initialTaskId undefined: read ?task= from the browser URL (Mission control links there).
const taskIdFromLocation = (): string | null => {
  if (typeof window === "undefined") return null;
  const id = new URLSearchParams(window.location.search).get("task");
  return id === null || id.trim() === "" ? null : id.slice(0, 128);
};

export const AgentRunsWorkspace = ({
  gateway: suppliedGateway,
  initialTaskId,
}: AgentRunsWorkspaceProps) => {
  const [gateway] = useState(
    () => suppliedGateway ?? createBrowserAgentOpsGateway()
  );
  const [state, setState] = useState<ListState>({ type: "loading" });
  const [statusFilter, setStatusFilter] = useState<AgentTaskStatusValue | "">(
    ""
  );
  const [kindFilter, setKindFilter] = useState<AgentTaskKindValue | "">("");
  const [detail, setDetail] = useState<DetailState | null>(null);
  const [draft, setDraft] = useState<Draft>(BLANK_DRAFT);
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState("");
  const [createFeedback, setCreateFeedback] = useState<string | null>(null);
  const [createOpen, setCreateOpen] = useState(false);

  const load = useCallback(async () => {
    setState({ type: "loading" });
    try {
      const tasks = await gateway.listTasks({
        ...(statusFilter === "" ? {} : { status: statusFilter }),
        ...(kindFilter === "" ? {} : { kind: kindFilter }),
        limit: 200,
      });
      return setState({ type: "ready", tasks });
    } catch (error) {
      return setState(
        isOperatorAccessDenied(error)
          ? { type: "forbidden" }
          : { type: "error", message: describeAgentOpsFailure(error) }
      );
    }
  }, [gateway, statusFilter, kindFilter]);

  useEffect(() => {
    void load();
    return;
  }, [load]);

  const openDetail = useCallback(
    async (id: string) => {
      setDetail({ type: "loading", id });
      try {
        return setDetail({
          type: "ready",
          id,
          detail: await gateway.getTask(id),
        });
      } catch (error) {
        return setDetail({
          type: "error",
          id,
          message: describeAgentOpsFailure(error),
        });
      }
    },
    [gateway]
  );

  useEffect(() => {
    const id =
      initialTaskId === undefined ? taskIdFromLocation() : initialTaskId;
    if (id !== null && id !== "") void openDetail(id);
    return;
  }, [initialTaskId, openDetail]);

  const toggle = (id: string): void => {
    setNote("");
    if (detail?.id === id) {
      setDetail(null);
    } else void openDetail(id);
  };

  const replaceTask = (task: AgentTaskOutput): void => {
    setState((current) =>
      current.type === "ready"
        ? { type: "ready", tasks: upsertById(current.tasks, task) }
        : current
    );
  };

  const changeStatus = async (
    task: AgentTaskOutput,
    status: AgentTaskStatusValue
  ): Promise<void> => {
    if (status === task.status) return;
    setBusy(true);
    try {
      const next = await gateway.updateTask({ id: task.id, status });
      replaceTask(next);
      await gateway.appendEvent({
        taskId: task.id,
        level: "info",
        message: `Operator set status ${task.status} -> ${status}`,
      });
      if (detail?.id === task.id) await openDetail(task.id);
      setFeedback(`${task.title}: ${labelFor(STATUS_LABELS, status)}`);
    } catch (error) {
      setFeedback(describeAgentOpsFailure(error));
    } finally {
      setBusy(false);
    }
  };

  const create = async (): Promise<void> => {
    if (draft.title.trim() === "" || draft.agent.trim() === "") {
      setCreateFeedback("Title and agent are required.");
      return;
    }
    setBusy(true);
    setCreateFeedback(null);
    try {
      const task = await gateway.createTask({
        kind: draft.kind,
        agent: draft.agent,
        title: draft.title,
        ...(draft.summary.trim() === "" ? {} : { summary: draft.summary }),
      });
      replaceTask(task);
      setDraft({ ...BLANK_DRAFT, kind: draft.kind, agent: draft.agent });
      const created = `Created ${task.title}`;
      setCreateFeedback(created);
      setFeedback(created);
    } catch (error) {
      setCreateFeedback(describeAgentOpsFailure(error));
    } finally {
      setBusy(false);
    }
  };

  const appendNote = async (taskId: string): Promise<void> => {
    if (note.trim() === "") return;
    setBusy(true);
    try {
      await gateway.appendEvent({ taskId, level: "info", message: note });
      setNote("");
      await openDetail(taskId);
      setFeedback("Event added.");
    } catch (error) {
      setFeedback(describeAgentOpsFailure(error));
    } finally {
      setBusy(false);
    }
  };

  if (state.type === "forbidden")
    return <OperatorAccessRequired feature="agent-runs" />;

  const statusOptions = [
    { label: "All", value: "" as const },
    ...AGENT_TASK_STATUS_VALUES.map((status) => ({
      label: labelFor(STATUS_LABELS, status),
      value: status,
    })),
  ];
  const kindOptions = [
    { label: "All Kinds", value: "" as const },
    ...AGENT_TASK_KIND_VALUES.map((kind) => ({
      label: labelFor(TASK_KIND_LABELS, kind),
      value: kind,
    })),
  ];
  const rowStatusOptions = AGENT_TASK_STATUS_VALUES.map((status) => ({
    label: labelFor(STATUS_LABELS, status),
    value: status,
  }));
  const newKindOptions = AGENT_TASK_KIND_VALUES.map((kind) => ({
    label: labelFor(TASK_KIND_LABELS, kind),
    value: kind,
  }));

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-border bg-card px-4 py-3">
        <div className="flex flex-wrap items-center gap-2">
          <SegmentedControl
            ariaLabel="Filter by status"
            onChange={(value) => setStatusFilter(value)}
            options={statusOptions}
            value={statusFilter}
          />
          <SegmentedControl
            ariaLabel="Filter by kind"
            onChange={(value) => setKindFilter(value)}
            options={kindOptions}
            value={kindFilter}
          />
        </div>
        <div className="flex items-center gap-2">
          <Button
            aria-label="Reload tasks"
            onClick={() => void load()}
            type="button"
            variant="secondary"
          >
            <RotateCcw aria-hidden="true" className="size-4" />
            Reload
          </Button>
          <Button onClick={() => setCreateOpen(true)} type="button">
            <Plus aria-hidden="true" className="size-4" />
            New task
          </Button>
        </div>
      </div>

      <TerminalDrawer
        description="Manual entry. Agents create tasks through agentOps.tasks.create with the same fields."
        onOpenChange={(next) => {
          setCreateOpen(next);
          if (!next) setCreateFeedback(null);
        }}
        open={createOpen}
        title="Create task"
      >
        <section aria-labelledby="agent-runs-create" className="space-y-4">
          <h2 className="sr-only" id="agent-runs-create">
            Create task
          </h2>
          <div className="grid gap-3">
            <div className="grid gap-1">
              <span className="font-medium text-muted-foreground text-xs">
                Kind
              </span>
              <TerminalSelect
                ariaLabel="New task kind"
                onChange={(kind) =>
                  setDraft({ ...draft, kind: kind as AgentTaskKindValue })
                }
                options={newKindOptions}
                triggerClassName={selectClass}
                value={draft.kind}
              />
            </div>
            <label className="grid gap-1 text-xs">
              <span className="font-medium text-muted-foreground">Agent</span>
              <Input
                aria-label="New task agent"
                maxLength={100}
                onChange={(event) =>
                  setDraft({ ...draft, agent: event.target.value })
                }
                value={draft.agent}
              />
            </label>
            <label className="grid gap-1 text-xs">
              <span className="font-medium text-muted-foreground">Title</span>
              <Input
                aria-label="New task title"
                maxLength={300}
                onChange={(event) =>
                  setDraft({ ...draft, title: event.target.value })
                }
                value={draft.title}
              />
            </label>
            <label className="grid gap-1 text-xs">
              <span className="font-medium text-muted-foreground">
                Summary (optional)
              </span>
              <Input
                aria-label="New task summary"
                maxLength={4000}
                onChange={(event) =>
                  setDraft({ ...draft, summary: event.target.value })
                }
                value={draft.summary}
              />
            </label>
            <Button
              disabled={busy}
              onClick={() => {
                void create();
              }}
              type="button"
            >
              <Plus aria-hidden="true" className="size-4" />
              Create task
            </Button>
            {createFeedback === null ? null : (
              <p
                aria-live="polite"
                className="text-foreground text-sm"
                role="status"
              >
                {createFeedback}
              </p>
            )}
          </div>
        </section>
      </TerminalDrawer>

      <div aria-live="polite" className="min-h-5 text-sm" role="status">
        {feedback}
      </div>
      {state.type === "loading" ? (
        <p aria-busy="true" className="text-muted-foreground text-sm">
          Loading tasks…
        </p>
      ) : state.type === "error" ? (
        <div className="space-y-2" role="alert">
          <p className="text-sm">{state.message}</p>
          <Button onClick={() => void load()} type="button" variant="secondary">
            Retry
          </Button>
        </div>
      ) : state.tasks.length === 0 ? (
        <p className="rounded-xl border border-border bg-card p-4 text-muted-foreground text-sm">
          No tasks match. Agents record tasks through the agentOps API, or
          create one with New task.
        </p>
      ) : (
        // `relative` makes the scroll box the containing block of the absolutely
        // positioned sr-only "Expand" label, so it cannot widen the page on a phone.
        <div
          className="relative overflow-x-auto rounded-xl border border-border bg-card p-2"
          data-agent-tasks-scroll
        >
          <Table
            containerClassName="overflow-visible"
            className="w-full text-sm"
            data-click-private=""
          >
            <TableCaption className="sr-only">Agent tasks</TableCaption>
            <TableHeader>
              <TableRow className="border-border border-b text-left text-muted-foreground text-xs">
                <TableHead className="text-muted-foreground" scope="col">
                  <span className="sr-only">Expand</span>
                </TableHead>
                <TableHead className="text-muted-foreground" scope="col">
                  Task
                </TableHead>
                <TableHead className="text-muted-foreground" scope="col">
                  Kind
                </TableHead>
                <TableHead className="text-muted-foreground" scope="col">
                  Agent
                </TableHead>
                <TableHead className="text-muted-foreground" scope="col">
                  Status
                  <InfoGlyph text="Running sets the started time once. Succeeded, failed and cancelled set the finished time. Queued clears both." />
                </TableHead>
                <TableHead
                  className="text-right text-muted-foreground"
                  scope="col"
                >
                  Duration
                </TableHead>
                <TableHead className="text-muted-foreground" scope="col">
                  Metrics
                </TableHead>
                <TableHead
                  className="text-right text-muted-foreground"
                  scope="col"
                >
                  Updated (UTC)
                </TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {state.tasks.map((task) => {
                const open = detail?.id === task.id;
                return (
                  <Fragment key={task.id}>
                    <TableRow
                      className={`border-border border-b [&>td]:align-top [&>th]:align-top ${
                        open ? "bg-primary-subtle/20" : ""
                      }`}
                      data-task-id={task.id}
                    >
                      <TableCell className="whitespace-normal py-1">
                        <Button
                          aria-expanded={open}
                          aria-label={`${open ? "Collapse" : "Expand"} ${task.title}`}
                          onClick={() => toggle(task.id)}
                          type="button"
                          variant="ghost"
                        >
                          {open ? (
                            <ChevronDown
                              aria-hidden="true"
                              className="size-4"
                            />
                          ) : (
                            <ChevronRight
                              aria-hidden="true"
                              className="size-4"
                            />
                          )}
                        </Button>
                      </TableCell>
                      <TableHead
                        className="h-auto whitespace-normal py-1 font-normal"
                        scope="row"
                      >
                        <span className="font-medium text-foreground">
                          {task.title}
                        </span>
                        {task.summary === null ? null : (
                          <div className="text-muted-foreground text-xs">
                            {task.summary.slice(0, 200)}
                          </div>
                        )}
                      </TableHead>
                      <TableCell className="whitespace-normal py-1">
                        <Badge variant="outline">
                          {labelFor(TASK_KIND_LABELS, task.kind)}
                        </Badge>
                      </TableCell>
                      <TableCell className="whitespace-normal py-1 font-mono text-xs">
                        {task.agent}
                      </TableCell>
                      <TableCell className="whitespace-normal py-1">
                        <TerminalSelect
                          ariaLabel={`${task.title} status`}
                          className="w-36"
                          disabled={busy}
                          onChange={(nextStatus) =>
                            void changeStatus(
                              task,
                              nextStatus as AgentTaskStatusValue
                            )
                          }
                          options={rowStatusOptions}
                          triggerClassName={selectClass}
                          value={task.status}
                        />
                      </TableCell>
                      <TableCell className="whitespace-normal py-1 text-right font-mono text-xs tabular-nums">
                        {formatDuration(task)}
                      </TableCell>
                      <TableCell className="whitespace-normal py-1 font-mono text-xs">
                        {formatMetrics(task.metrics)}
                      </TableCell>
                      <TableCell className="whitespace-normal py-1 text-right font-mono text-muted-foreground text-xs tabular-nums">
                        {formatTimestamp(task.updatedAt)}
                      </TableCell>
                    </TableRow>
                    {open ? (
                      <TableRow className="border-border border-b bg-background/60 hover:bg-background/60">
                        <TableCell
                          className="whitespace-normal p-4"
                          colSpan={8}
                        >
                          {detail?.type === "loading" ? (
                            <p
                              aria-busy="true"
                              className="py-2 text-muted-foreground text-xs"
                            >
                              Loading events…
                            </p>
                          ) : detail?.type === "error" ? (
                            <p className="py-2 text-xs" role="alert">
                              {detail.message}
                            </p>
                          ) : detail?.type === "ready" ? (
                            <TaskDetail detail={detail.detail} />
                          ) : null}
                          <div className="mt-3 flex gap-2">
                            <Input
                              aria-label={`Event for ${task.title}`}
                              maxLength={2000}
                              onChange={(event) => setNote(event.target.value)}
                              placeholder="Operator note (appended as info event)"
                              value={note}
                            />
                            <Button
                              disabled={busy}
                              onClick={() => void appendNote(task.id)}
                              type="button"
                              variant="secondary"
                            >
                              Add event
                            </Button>
                          </div>
                        </TableCell>
                      </TableRow>
                    ) : null}
                  </Fragment>
                );
              })}
            </TableBody>
          </Table>
        </div>
      )}
    </div>
  );
};
