"use client";

import {
  createApiClient,
  type EngineStatus,
  type EnginesStatusOutput,
  type EngineUnitHealth,
  engineUnitHealth,
} from "@darkfactory/api";
import {
  Button,
  Panel,
  StatCard,
  StatusBadge,
  Table,
  TableBody,
  TableCaption,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@darkfactory/ui";
import { RotateCcw } from "lucide-react";
import { useCallback, useEffect, useState } from "react";

import { OperatorAccessRequired } from "./agent-ops-client.tsx";
import { describeApiFailure } from "./api-failure.ts";

// Engines view (audit phase 5): state of the rig trading-engine timers (engines.status). Read-only:
// it shows unit state only and cannot start, stop or change an engine.

export interface EnginesGateway {
  readonly status: () => Promise<EnginesStatusOutput>;
}

export const createBrowserEnginesGateway = (): EnginesGateway => {
  let client: ReturnType<typeof createApiClient> | undefined;
  return Object.freeze({
    status: () => {
      client ??= createApiClient({ baseUrl: window.location.origin });
      return client.engines.status({});
    },
  });
};

export const ENGINES_REFRESH_MS = 60_000;

/** Summary order on the page: healthy first, then the states that need a look. */
const HEALTH_LABELS = ["OK", "Running", "Timer off", "Failed"] as const;

type Health = Readonly<{
  label: (typeof HEALTH_LABELS)[number];
  tone: "success" | "warning" | "info" | "destructive";
}>;

const HEALTH_DISPLAY: Readonly<Record<EngineUnitHealth, Health>> = {
  failed: { label: "Failed", tone: "destructive" },
  ok: { label: "OK", tone: "success" },
  running: { label: "Running", tone: "info" },
  timer_off: { label: "Timer off", tone: "warning" },
};

// The engine unit rule shared with the Status page (engineUnitHealth in @darkfactory/api).
export const engineHealth = (engine: EngineStatus): Health =>
  HEALTH_DISPLAY[engineUnitHealth(engine)];

const when = (value: string): string =>
  new Date(value).toLocaleString("en-US", {
    dateStyle: "short",
    timeStyle: "short",
  });

type EngineRunTimes = Pick<
  EngineStatus,
  "lastExitAt" | "lastRunAt" | "nextRunAt" | "timerActive"
>;

/**
 * The last run time, or that systemd has no run of this unit on record. An empty trigger time does
 * not prove the unit never ran (a reboot clears it for a timer without Persistent=, and a manual
 * start has none), so the text names the service's last exit when systemd reports one.
 */
export const lastRunText = (engine: EngineRunTimes): string => {
  if (engine.lastRunAt !== null) return when(engine.lastRunAt);
  return engine.lastExitAt === null
    ? "no run on record"
    : `no timer run on record (service last exited ${when(engine.lastExitAt)})`;
};

/** The next run time, or why there is none: the timer is off, or it is on with no run planned. */
export const nextRunText = (engine: EngineRunTimes): string => {
  if (engine.nextRunAt !== null) return when(engine.nextRunAt);
  return engine.timerActive
    ? "not scheduled (timer on, no next run reported)"
    : "not scheduled (timer off)";
};

type State =
  | Readonly<{ type: "loading" }>
  | Readonly<{ type: "forbidden" }>
  | Readonly<{ type: "error"; message: string }>
  | Readonly<{ type: "ready"; data: EnginesStatusOutput }>;

export const EnginesWorkspace = ({
  gateway: supplied,
}: Readonly<{ gateway?: EnginesGateway }>) => {
  const [gateway] = useState(() => supplied ?? createBrowserEnginesGateway());
  const [state, setState] = useState<State>({ type: "loading" });
  const load = useCallback(async () => {
    try {
      return setState({ type: "ready", data: await gateway.status() });
    } catch (error) {
      const failure = describeApiFailure(error);
      return setState(
        failure.kind === "forbidden"
          ? { type: "forbidden" }
          : { type: "error", message: `${failure.code}: ${failure.message}` }
      );
    }
  }, [gateway]);
  useEffect(() => {
    void load();
    const timer = window.setInterval(() => void load(), ENGINES_REFRESH_MS);
    return () => window.clearInterval(timer);
  }, [load]);

  if (state.type === "forbidden")
    return <OperatorAccessRequired feature="engines" />;
  if (state.type === "loading")
    return (
      <p
        aria-busy="true"
        className="text-muted-foreground text-sm"
        role="status"
      >
        Loading engine status…
      </p>
    );
  if (state.type === "error")
    return (
      <div className="space-y-3" data-engines-state="error">
        <p className="text-sm" role="alert">
          Engine status unavailable. {state.message}
        </p>
        <Button onClick={() => void load()} variant="outline">
          <RotateCcw aria-hidden="true" className="size-4" />
          Retry now
        </Button>
      </div>
    );

  const { data } = state;
  const counts = HEALTH_LABELS.map((label) => ({
    label,
    value: data.engines.filter((engine) => engineHealth(engine).label === label)
      .length,
  }));
  return (
    <div className="space-y-6" data-engines-state="ready">
      {data.stale ? (
        <p className="text-sm" data-engines-stale="" role="alert">
          The rig has not pushed for more than 3 minutes. These states may be
          old.
        </p>
      ) : null}
      <div
        className="grid grid-cols-2 gap-3 md:grid-cols-4"
        data-engines-summary=""
      >
        {counts.map((count) => (
          <StatCard
            className="gap-1 px-4 py-3"
            key={count.label}
            label={count.label}
            value={count.value}
          />
        ))}
      </div>
      <Panel
        description={
          <span role="note">
            Timer state from the rig, pushed every minute. Read-only: no logs,
            and nothing here starts or stops an engine. Pushed{" "}
            {when(data.generatedAt)}.
          </span>
        }
        flush={data.engines.length > 0}
        title="Engine timers"
      >
        {data.engines.length === 0 ? (
          <p className="text-muted-foreground text-sm">
            No engine timers found.
          </p>
        ) : (
          <Table className="text-sm">
            <TableCaption className="sr-only">Engine timers</TableCaption>
            <TableHeader>
              <TableRow>
                <TableHead scope="col">Engine</TableHead>
                <TableHead scope="col">State</TableHead>
                <TableHead className="hidden sm:table-cell" scope="col">
                  Last run
                </TableHead>
                <TableHead className="hidden sm:table-cell" scope="col">
                  Next run
                </TableHead>
                <TableHead className="hidden sm:table-cell" scope="col">
                  Result
                </TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {data.engines.map((engine) => {
                const health = engineHealth(engine);
                return (
                  <TableRow data-engine={engine.unit} key={engine.unit}>
                    <TableHead
                      className="h-auto whitespace-normal font-mono"
                      scope="row"
                    >
                      {engine.unit}
                      {/* Phones show only two columns, so the runs stack under the name. */}
                      <span
                        className="block font-normal font-sans text-muted-foreground text-xs sm:hidden"
                        data-engine-runs-mobile=""
                      >
                        {`Last ${lastRunText(engine)} · Next ${nextRunText(engine)}`}
                        {engine.result === "success"
                          ? ""
                          : ` · ${engine.result}`}
                      </span>
                    </TableHead>
                    <TableCell>
                      <StatusBadge
                        data-health={health.label}
                        status={health.tone}
                      >
                        {health.label}
                      </StatusBadge>
                    </TableCell>
                    <TableCell className="hidden sm:table-cell">
                      {lastRunText(engine)}
                    </TableCell>
                    <TableCell className="hidden sm:table-cell">
                      {nextRunText(engine)}
                    </TableCell>
                    <TableCell className="hidden text-muted-foreground sm:table-cell">
                      {engine.result}
                      {engine.exitStatus === null || engine.exitStatus === 0
                        ? ""
                        : ` (exit ${engine.exitStatus})`}
                    </TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        )}
      </Panel>
    </div>
  );
};
