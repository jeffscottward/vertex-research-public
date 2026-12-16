// What: Dependency-injected tick runner that drains due agent outcome watcher outbox timeouts
// and prunes expired concurrency leases and old non-curated traces.
// Used by: scripts/vertex-agent-outcomes-tick.ts.
// See: docs/vertex-rebuild/durable-agent-outcomes-design.md.
import { hostname } from "node:os";
import {
  type AgentDurableOutcomesRepository,
  createAgentDurableOutcomesRepository,
  createNodeDatabase,
  DURABLE_DRAIN_LIMIT_DEFAULT,
  DURABLE_DRAIN_LIMIT_MAX,
  DURABLE_RETENTION_DAYS_DEFAULT,
} from "@darkfactory/db/server";

export type AgentOutcomesTickHandle = Readonly<{
  repository: Pick<
    AgentDurableOutcomesRepository,
    "drainDueWatcherTimeouts" | "pruneRetention"
  >;
  close: () => Promise<void>;
}>;

export type AgentOutcomesTickOptions = Readonly<{
  env: Readonly<Record<string, string | undefined>>;
  openRepository?: (databaseUrl: string) => AgentOutcomesTickHandle;
  stdout: Pick<NodeJS.WriteStream, "write">;
  stderr: Pick<NodeJS.WriteStream, "write">;
  host?: string;
  pid?: number;
}>;

const parseBoundedInt = (
  raw: string | undefined,
  fallback: number,
  min: number,
  max: number,
  name: string
): number => {
  if (raw === undefined || raw.trim().length === 0) return fallback;
  const parsed = Number(raw.trim());
  if (!Number.isInteger(parsed) || parsed < min || parsed > max) {
    throw new Error(`${name} must be an integer between ${min} and ${max}`);
  }
  return parsed;
};

const defaultOpenRepository = (
  databaseUrl: string
): AgentOutcomesTickHandle => {
  const resource = createNodeDatabase({
    connectionString: databaseUrl,
    maxConnections: 2,
  });
  return {
    repository: createAgentDurableOutcomesRepository(resource.db),
    close: resource.close,
  };
};

export const runAgentOutcomesTick = async (
  options: AgentOutcomesTickOptions
): Promise<number> => {
  const databaseUrl = options.env["DATABASE_URL"]?.trim();
  if (databaseUrl === undefined || databaseUrl.length === 0) {
    options.stderr.write("DATABASE_URL is required\n");
    return 1;
  }

  let limit: number;
  let retentionDays: number;
  try {
    limit = parseBoundedInt(
      options.env["AGENT_OUTCOMES_TICK_LIMIT"],
      DURABLE_DRAIN_LIMIT_DEFAULT,
      1,
      DURABLE_DRAIN_LIMIT_MAX,
      "AGENT_OUTCOMES_TICK_LIMIT"
    );
    retentionDays = parseBoundedInt(
      options.env["AGENT_OUTCOMES_RETENTION_DAYS"],
      DURABLE_RETENTION_DAYS_DEFAULT,
      0,
      3650,
      "AGENT_OUTCOMES_RETENTION_DAYS"
    );
  } catch (error) {
    options.stderr.write(`${(error as Error).message}\n`);
    return 1;
  }

  const defaultOwner = `agent-outcomes-tick:${options.host ?? hostname()}:${options.pid ?? process.pid}`;
  const leaseOwner =
    options.env["AGENT_OUTCOMES_LEASE_OWNER"]?.trim() || defaultOwner;

  const open = options.openRepository ?? defaultOpenRepository;
  const handle = open(databaseUrl);
  try {
    const drain = await handle.repository.drainDueWatcherTimeouts({
      leaseOwner,
      limit,
    });
    const prune =
      retentionDays > 0
        ? await handle.repository.pruneRetention({ retentionDays })
        : { prunedLeases: 0, prunedWatchers: 0, prunedTraces: 0 };

    options.stdout.write(
      `${JSON.stringify({
        ok: true,
        ...drain,
        ...prune,
      })}\n`
    );
    return 0;
  } catch (error) {
    options.stderr.write(
      `agent-outcomes tick failed: ${error instanceof Error ? error.message : String(error)}\n`
    );
    return 1;
  } finally {
    await handle.close();
  }
};
