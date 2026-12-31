"use client";

import {
  type ApiClient,
  createApiClient,
  type InstantBacktestSeries,
  type StrategyDefinitionGetOutput,
  type StrategyDefinitionSummary,
  type StrategyValidationRun,
  type StrategyValidationSubmitInput,
  type StrategyValidationSummary,
} from "@darkfactory/api";
import { Button } from "@darkfactory/ui";
import { useId, useState } from "react";

import {
  describeAgentOpsFailure,
  formatTimestamp,
  labelFor,
  STATUS_LABELS,
} from "./agent-ops-client.tsx";
import { NumberField } from "./number-field.tsx";
import { TerminalSelect } from "./quant-controls.tsx";
import { StrategyValidationReportView } from "./strategy-validation-report.tsx";
import {
  caseCount,
  DEFAULT_VALIDATION_FORM,
  gateLabel,
  RULE_KIND_OPTIONS,
  RULE_LISTS,
  signedPercent,
  toValidationInput,
  VALIDATION_FAMILY_LABELS,
  type ValidationForm,
  withSeries,
} from "./strategy-validations-model.ts";
import { ValidationTable } from "./strategy-validation-table.tsx";
import { useStrategyValidations } from "./use-strategy-validations.ts";

// Sealed strategy validation on the Optimizations page: start a run on stored daily bars, follow it
// while the research worker runs it (about 15 minutes) and read its report. Research only; there is
// no order path here or behind the API.

const POLL_MS = 15_000;
const inputClass =
  "min-h-11 w-full min-w-0 rounded-md border bg-background px-3 text-sm";

export interface StrategyValidationsGateway {
  readonly definition: (id: string) => Promise<StrategyDefinitionGetOutput>;
  readonly definitions: () => Promise<readonly StrategyDefinitionSummary[]>;
  readonly get: (id: string) => Promise<StrategyValidationRun>;
  readonly list: () => Promise<readonly StrategyValidationSummary[]>;
  readonly series: () => Promise<readonly InstantBacktestSeries[]>;
  readonly submit: (
    input: StrategyValidationSubmitInput
  ) => Promise<StrategyValidationRun>;
}

export const createStrategyValidationsGateway = (
  client: () => ApiClient
): StrategyValidationsGateway => ({
  definition: (id) => client().backtestRuns.definitions.get({ id }),
  definitions: async () =>
    (await client().backtestRuns.definitions.list({ limit: 100 })).definitions,
  get: (id) => client().backtestRuns.validations.get({ id }),
  list: async () => (await client().backtestRuns.validations.list({})).runs,
  series: async () => (await client().instantBacktest.series()).series,
  submit: (input) => client().backtestRuns.validations.submit(input),
});

/** Builds the API client on each call, so server rendering never reads `window`. */
const browserGateway = createStrategyValidationsGateway(() =>
  createApiClient({ baseUrl: window.location.origin })
);

const Field = ({
  label,
  children,
}: Readonly<{ label: string; children: (id: string) => React.ReactNode }>) => {
  const id = useId();
  return (
    <div className="grid min-w-0 content-start gap-1">
      <label className="font-medium text-sm" htmlFor={id}>
        {label}
      </label>
      {children(id)}
    </div>
  );
};

const TextField = ({
  label,
  value,
  onChange,
  type = "text",
  inputMode,
  maxLength,
}: Readonly<{
  label: string;
  value: string;
  onChange: (value: string) => void;
  type?: "text" | "date";
  inputMode?: "numeric" | "decimal";
  maxLength?: number;
}>) => (
  <Field label={label}>
    {(id) => (
      <input
        className={inputClass}
        id={id}
        inputMode={inputMode}
        maxLength={maxLength}
        onChange={(event) => onChange(event.target.value)}
        type={type}
        value={value}
      />
    )}
  </Field>
);

type Choices = Readonly<{
  series: readonly InstantBacktestSeries[];
  definitions: readonly StrategyDefinitionSummary[];
}>;

const StartForm = ({
  gateway,
  choices,
  onStarted,
}: Readonly<{
  gateway: StrategyValidationsGateway;
  choices: Choices;
  onStarted: (run: StrategyValidationRun) => void;
}>) => {
  const [form, setForm] = useState<ValidationForm>(() => {
    const [first] = choices.series;
    return first === undefined
      ? DEFAULT_VALIDATION_FORM
      : withSeries(DEFAULT_VALIDATION_FORM, first);
  });
  const [sending, setSending] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const set = (patch: Partial<ValidationForm>) =>
    setForm((current) => ({ ...current, ...patch }));
  const count = caseCount(form);

  const start = async () => {
    setMessage(null);
    setSending(true);
    try {
      const chosen = form.ruleKind === "dsl" ? form.definitionIds : [];
      const loaded = await Promise.all(
        chosen.map(
          async (id) =>
            [id, (await gateway.definition(id)).revision.definition] as const
        )
      );
      const request = toValidationInput(form, new Map(loaded));
      if ("error" in request) setMessage(request.error);
      else onStarted(await gateway.submit(request.input));
    } catch (error) {
      setMessage(describeAgentOpsFailure(error));
    }
    setSending(false);
  };

  return (
    <form
      aria-label="New sealed validation"
      className="grid gap-4 rounded-md border border-border p-4"
      onSubmit={(event) => {
        event.preventDefault();
        void start();
      }}
    >
      <div className="grid gap-4 md:grid-cols-3">
        <TextField
          label="Name"
          maxLength={120}
          onChange={(name) => set({ name })}
          value={form.name}
        />
        <Field label="Strategy family">
          {(id) => (
            <TerminalSelect
              id={id}
              onChange={(family) => set({ family })}
              options={(
                Object.keys(
                  VALIDATION_FAMILY_LABELS
                ) as ValidationForm["family"][]
              ).map((family) => ({
                label: VALIDATION_FAMILY_LABELS[family],
                value: family,
              }))}
              triggerClassName={inputClass}
              value={form.family}
            />
          )}
        </Field>
        <Field label="Rule">
          {(id) => (
            <TerminalSelect
              id={id}
              onChange={(ruleKind) => set({ ruleKind })}
              options={RULE_KIND_OPTIONS}
              triggerClassName={inputClass}
              value={form.ruleKind}
            />
          )}
        </Field>
      </div>
      {form.ruleKind === "dsl" ? (
        <fieldset className="grid max-h-64 gap-1 overflow-y-auto rounded-md border border-border p-3">
          <legend className="px-1 font-medium text-sm">
            Saved definitions: each one is a case
          </legend>
          {choices.definitions.length === 0 ? (
            <p className="text-muted-foreground text-sm">
              No saved definitions.
            </p>
          ) : (
            choices.definitions.map(({ id, name }) => (
              <label
                className="flex min-h-11 items-center gap-3 text-sm"
                key={id}
              >
                <input
                  checked={form.definitionIds.includes(id)}
                  className="size-4"
                  onChange={(event) =>
                    set({
                      definitionIds: event.target.checked
                        ? [...form.definitionIds, id]
                        : form.definitionIds.filter((item) => item !== id),
                    })
                  }
                  type="checkbox"
                />
                {name}
              </label>
            ))
          )}
        </fieldset>
      ) : (
        <div className="grid gap-4 md:grid-cols-3">
          {RULE_LISTS[form.ruleKind].map(({ key, label }) => (
            <TextField
              key={key}
              label={label}
              onChange={(value) =>
                set({ lists: { ...form.lists, [key]: value } })
              }
              value={form.lists[key]}
            />
          ))}
        </div>
      )}
      <div className="grid gap-4 md:grid-cols-4">
        <Field label="Symbol (daily bars)">
          {(id) => (
            <TerminalSelect
              id={id}
              onChange={(symbol) =>
                setForm((current) =>
                  withSeries(
                    current,
                    choices.series.find(
                      (item) => item.symbol === symbol
                    ) as InstantBacktestSeries
                  )
                )
              }
              options={choices.series.map(({ symbol }) => ({
                label: symbol,
                value: symbol,
              }))}
              placeholder="No stored daily bars"
              triggerClassName={inputClass}
              value={form.symbol}
            />
          )}
        </Field>
        <TextField
          label="From"
          onChange={(from) => set({ from })}
          type="date"
          value={form.from}
        />
        <TextField
          label="To"
          onChange={(to) => set({ to })}
          type="date"
          value={form.to}
        />
        <NumberField
          label="Cost per side (bps)"
          onChange={(costBps) => set({ costBps })}
          step={0.5}
          value={form.costBps}
        />
        <TextField
          inputMode="numeric"
          label="Variants tried before"
          onChange={(priorCount) => set({ priorCount })}
          value={form.priorCount}
        />
        <TextField
          inputMode="decimal"
          label="Variance of their Sharpe ratios"
          onChange={(priorVariance) => set({ priorVariance })}
          value={form.priorVariance}
        />
      </div>
      <p className="text-muted-foreground text-xs">
        Count every variant of this idea that somebody tried before, also in
        other studies. A count that is too low makes luck look like skill. The
        variance is per bar, and it is needed when the count is above 0.
      </p>
      <div className="grid gap-4 md:grid-cols-3">
        <NumberField
          label="Train window (bars)"
          onChange={(trainBars) => set({ trainBars })}
          value={form.trainBars}
        />
        <NumberField
          label="Test window (bars)"
          onChange={(testBars) => set({ testBars })}
          value={form.testBars}
        />
        <NumberField
          label="Warm-up (bars)"
          onChange={(warmupBars) => set({ warmupBars })}
          value={form.warmupBars}
        />
      </div>
      <div className="flex flex-wrap items-center gap-3">
        <Button disabled={sending} type="submit">
          {sending ? "Starting…" : "Start validation"}
        </Button>
        <span className="text-muted-foreground text-sm" data-case-count="">
          {count} {count === 1 ? "case" : "cases"}
        </span>
      </div>
      {message === null ? null : (
        <p className="text-sm" role="alert">
          {message}
        </p>
      )}
    </form>
  );
};

/** The report cells of a run without a report. */
const withoutReport = ({ status }: StrategyValidationSummary): string =>
  status === "failed" ? "No report" : "Run not finished";

const RunsTable = ({
  runs,
  onOpen,
}: Readonly<{
  runs: readonly StrategyValidationSummary[];
  onOpen: (id: string) => void;
}>) => (
  <ValidationTable
    caption="Sealed validations"
    columns={[
      "Name",
      "Symbol",
      "Cases",
      "Status",
      "Gate",
      "Return",
      "Sharpe",
      "Created (UTC)",
      "Report",
    ]}
    rows={runs.map((run) => ({
      cells: [
        run.name,
        run.symbol,
        run.caseCount,
        labelFor(STATUS_LABELS, run.status),
        run.gateStatus === null
          ? withoutReport(run)
          : gateLabel(run.gateStatus, run.gateFailed),
        run.outOfSampleReturn === null
          ? withoutReport(run)
          : signedPercent(run.outOfSampleReturn),
        run.outOfSampleSharpe === null
          ? withoutReport(run)
          : run.outOfSampleSharpe.toFixed(2),
        formatTimestamp(run.createdAt),
        <Button
          aria-label={`Open ${run.name}`}
          key="open"
          onClick={() => onOpen(run.id)}
          type="button"
          variant="secondary"
        >
          Open
        </Button>,
      ],
      key: run.id,
    }))}
  />
);

const OpenRun = ({
  run,
  onClose,
}: Readonly<{ run: StrategyValidationRun; onClose: () => void }>) => (
  <section
    aria-label={`Validation ${run.spec.name}`}
    className="space-y-4 rounded-md border border-border p-4"
  >
    <div className="flex flex-wrap items-center justify-between gap-3">
      <h3 className="font-semibold text-base">{run.spec.name}</h3>
      <Button onClick={onClose} type="button" variant="secondary">
        Close report
      </Button>
    </div>
    {run.report === null ? (
      <p className="text-sm" role="status">
        {run.status === "queued"
          ? "Queued. The research worker takes it when no backtest waits."
          : run.status === "running"
            ? `Running since ${formatTimestamp(run.startedAt)} UTC. A run takes about 15 minutes.`
            : `Failed: ${run.error}`}
      </p>
    ) : (
      <StrategyValidationReportView report={run.report} />
    )}
  </section>
);

export type StrategyValidationsProps = Readonly<{
  gateway?: StrategyValidationsGateway;
  pollMs?: number;
}>;

export const StrategyValidations = ({
  gateway = browserGateway,
  pollMs = POLL_MS,
}: StrategyValidationsProps) => {
  const { list, open, problem, refresh, run } = useStrategyValidations(
    gateway,
    pollMs
  );
  const [choices, setChoices] = useState<Choices | null>(null);
  const [formOpen, setFormOpen] = useState(false);
  const [message, setMessage] = useState<string | null>(null);

  const show = (id: string | null) => {
    setMessage(null);
    open(id);
  };

  const showForm = async () => {
    setMessage(null);
    try {
      const [series, definitions] = await Promise.all([
        gateway.series(),
        gateway.definitions(),
      ]);
      setChoices({
        definitions,
        series: series.filter((item) => item.timeframe === "1d"),
      });
      setFormOpen(true);
    } catch (error) {
      setMessage(describeAgentOpsFailure(error));
    }
  };

  // The optimizer workspace above already shows the operator notice.
  if (list.type === "forbidden") return null;

  return (
    <section aria-label="Sealed validation" className="space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="max-w-2xl space-y-1">
          <h2 className="font-semibold text-lg">Sealed validation</h2>
          <p className="text-muted-foreground text-sm">
            Tests a strategy one daily bar at a time, so it cannot see later
            prices. A run takes about 15 minutes on the research worker.
            Research only: a result never allows a trade.
          </p>
        </div>
        <Button
          onClick={() => (formOpen ? setFormOpen(false) : void showForm())}
          type="button"
          variant={formOpen ? "secondary" : "default"}
        >
          {formOpen ? "Close form" : "New validation"}
        </Button>
      </div>
      {(message ?? problem) === null ? null : (
        <p className="text-sm" role="alert">
          {message ?? problem}
        </p>
      )}
      {formOpen && choices !== null ? (
        <StartForm
          choices={choices}
          gateway={gateway}
          onStarted={(started) => {
            setFormOpen(false);
            show(started.id);
            void refresh();
          }}
        />
      ) : null}
      {run === null ? null : <OpenRun onClose={() => show(null)} run={run} />}
      {list.type === "loading" ? (
        <p aria-busy="true" className="text-muted-foreground text-sm">
          Loading validations…
        </p>
      ) : list.type === "error" ? (
        <div className="space-y-2" role="alert">
          <p className="text-sm">{list.message}</p>
          <Button
            onClick={() => void refresh()}
            type="button"
            variant="secondary"
          >
            Retry
          </Button>
        </div>
      ) : list.runs.length === 0 ? (
        <p className="text-muted-foreground text-sm">No validations.</p>
      ) : (
        <RunsTable onOpen={show} runs={list.runs} />
      )}
    </section>
  );
};
