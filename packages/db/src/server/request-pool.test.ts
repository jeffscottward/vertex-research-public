import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const driver = vi.hoisted(() => {
  type PoolErrorListener = (error: unknown) => void;
  interface PoolDouble {
    emitError: (error: unknown) => void;
    end: ReturnType<typeof vi.fn<() => Promise<void>>>;
    on: ReturnType<typeof vi.fn>;
    options: unknown;
  }
  const pools: PoolDouble[] = [];

  class Pool {
    options: unknown;
    private readonly errorListeners: PoolErrorListener[] = [];
    end = vi.fn(async () => undefined);
    on = vi.fn((event: string, listener: PoolErrorListener) => {
      if (event === "error") this.errorListeners.push(listener);
      return this;
    });
    emitError = (error: unknown): void => {
      for (const listener of this.errorListeners) listener(error);
    };

    constructor(options: unknown) {
      this.options = options;
      pools.push(this);
    }
  }

  const drizzle = vi.fn(({ client }: { client: unknown }) => ({
    client,
    kind: "pooled-drizzle",
  }));

  return { drizzle, Pool, pools };
});

vi.mock("pg", () => ({ Pool: driver.Pool }));
vi.mock("drizzle-orm/node-postgres", () => ({ drizzle: driver.drizzle }));

import { RequestDatabaseCapacityError } from "./request-database-shared.ts";
import {
  acquirePooledRequestDatabase,
  closeAllPooledRequestDatabases,
  DEFAULT_REQUEST_POOL_CONNECTION_TIMEOUT_MILLISECONDS,
  DEFAULT_REQUEST_POOL_IDLE_TIMEOUT_MILLISECONDS,
  DEFAULT_REQUEST_POOL_MAX_CONNECTIONS,
  MAX_CACHED_REQUEST_POOLS,
  MAX_REQUEST_POOL_CONNECTIONS,
  parseRequestPoolMaxConnections,
} from "./request-pool.ts";

const CONNECTION_STRING =
  "postgresql://vertex_web:secret@127.0.0.1:5433/vertex_research_development";

beforeEach(async () => {
  await closeAllPooledRequestDatabases();
  driver.pools.length = 0;
  driver.drizzle.mockClear();
  delete process.env["VERTEX_WEB_DB_POOL_MAX"];
});

afterEach(async () => {
  await closeAllPooledRequestDatabases();
  delete process.env["VERTEX_WEB_DB_POOL_MAX"];
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("parseRequestPoolMaxConnections", () => {
  it("accepts explicit integers and valid env integers within 1..MAX", () => {
    expect(parseRequestPoolMaxConnections(undefined, undefined)).toBe(
      DEFAULT_REQUEST_POOL_MAX_CONNECTIONS
    );
    expect(parseRequestPoolMaxConnections(4, "10")).toBe(4);
    expect(parseRequestPoolMaxConnections(undefined, "1")).toBe(1);
    expect(
      parseRequestPoolMaxConnections(
        undefined,
        String(MAX_REQUEST_POOL_CONNECTIONS)
      )
    ).toBe(MAX_REQUEST_POOL_CONNECTIONS);
  });

  it("rejects out-of-range, non-integer, or malformed max values", () => {
    for (const bad of [0, -1, 1.5, MAX_REQUEST_POOL_CONNECTIONS + 1]) {
      expect(() => parseRequestPoolMaxConnections(bad, undefined)).toThrow(
        TypeError
      );
    }
    for (const badEnv of [
      "",
      "0",
      "-2",
      "12.5",
      "12px",
      String(MAX_REQUEST_POOL_CONNECTIONS + 1),
    ]) {
      expect(() => parseRequestPoolMaxConnections(undefined, badEnv)).toThrow(
        TypeError
      );
    }
  });
});

describe("acquirePooledRequestDatabase", () => {
  it("creates one persistent pg.Pool per normalized config and reuses it across requests", async () => {
    const first = acquirePooledRequestDatabase({
      connectionString: CONNECTION_STRING,
    });
    const second = acquirePooledRequestDatabase({
      connectionString: CONNECTION_STRING,
    });

    expect(driver.pools).toHaveLength(1);
    expect(first.db).toBe(second.db);
    expect(driver.pools[0]?.options).toEqual({
      connectionString: CONNECTION_STRING,
      connectionTimeoutMillis:
        DEFAULT_REQUEST_POOL_CONNECTION_TIMEOUT_MILLISECONDS,
      idleTimeoutMillis: DEFAULT_REQUEST_POOL_IDLE_TIMEOUT_MILLISECONDS,
      max: DEFAULT_REQUEST_POOL_MAX_CONNECTIONS,
      query_timeout: 10_000,
    });
    // Per-request close is a safe no-op that keeps the warm pool alive.
    await first.close();
    expect(driver.pools[0]?.end).not.toHaveBeenCalled();

    // Shutdown hook closes every cached pool cleanly.
    expect(globalThis.__VERTEX_CLOSE_DB_POOLS__).toBe(
      closeAllPooledRequestDatabases
    );
    await globalThis.__VERTEX_CLOSE_DB_POOLS__?.();
    expect(driver.pools[0]?.end).toHaveBeenCalledOnce();
  });

  it("honors explicit maxConnections, env VERTEX_WEB_DB_POOL_MAX, and custom connectionTimeoutMillis", () => {
    process.env["VERTEX_WEB_DB_POOL_MAX"] = "6";
    acquirePooledRequestDatabase({
      connectionString: CONNECTION_STRING,
      connectionTimeoutMillis: 3500,
    });
    expect(driver.pools[0]?.options).toMatchObject({
      connectionTimeoutMillis: 3500,
      max: 6,
    });

    acquirePooledRequestDatabase({
      connectionString: CONNECTION_STRING,
      maxConnections: 10,
    });
    expect(driver.pools).toHaveLength(2);
    expect(driver.pools[1]?.options).toMatchObject({ max: 10 });
  });

  it("attaches a stateless pool error listener that writes a redacted marker to stderr", () => {
    const stderrSpy = vi
      .spyOn(process.stderr, "write")
      .mockImplementation(() => true);
    acquirePooledRequestDatabase({ connectionString: CONNECTION_STRING });
    driver.pools[0]?.emitError(new Error("backend terminated"));
    expect(stderrSpy).toHaveBeenCalledWith("VERTEX_DB_POOL_IDLE_ERROR\n");
  });

  it("refuses Cloudflare Workers runtime (fail closed)", () => {
    vi.stubGlobal("navigator", { userAgent: "Cloudflare-Workers" });
    expect(() =>
      acquirePooledRequestDatabase({ connectionString: CONNECTION_STRING })
    ).toThrow(
      "Persistent request database pools are not supported in Cloudflare Workers"
    );
  });

  it("fails fast with RequestDatabaseCapacityError when request signal is already aborted", () => {
    const controller = new AbortController();
    controller.abort();
    expect(() =>
      acquirePooledRequestDatabase({
        connectionString: CONNECTION_STRING,
        signal: controller.signal,
      })
    ).toThrow(RequestDatabaseCapacityError);
    expect(driver.pools).toHaveLength(0);
  });

  it("enforces request connection-string safety checks and cache pool cap", () => {
    expect(() =>
      acquirePooledRequestDatabase({
        connectionString: `${CONNECTION_STRING}?query_timeout=99999`,
      })
    ).toThrow(TypeError);

    for (let i = 0; i < MAX_CACHED_REQUEST_POOLS; i += 1) {
      acquirePooledRequestDatabase({
        connectionString: `postgresql://vertex_web:pw@127.0.0.1:5433/db_${i}`,
      });
    }
    expect(driver.pools).toHaveLength(MAX_CACHED_REQUEST_POOLS);
    expect(() =>
      acquirePooledRequestDatabase({
        connectionString: "postgresql://vertex_web:pw@127.0.0.1:5433/db_over",
      })
    ).toThrow(RangeError);
  });
});
