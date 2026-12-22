import { spawn, spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { request as httpRequest } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";

const runner = fileURLToPath(new URL("./run-server.mjs", import.meta.url));
const ORIGIN = "https://vertex.example.test:3451";
const PASSWORD = "web-role-password-for-tests";
const EXTRA_SECRET = "extra-bridge-token-for-tests";
const WEB_URL = `postgresql://vertex_web:${PASSWORD}@127.0.0.1:5433/vertex_research_development`;
const LEAST_PRIVILEGE_ROW = {
  bypass_row_security: false,
  create_database: false,
  create_role: false,
  matches: true,
  owns_database: false,
  owns_function: false,
  owns_relation: false,
  owns_schema: false,
  replication: false,
  role_member: false,
  session_matches: true,
  superuser: false,
};

const FAKE_PG = `"use strict";
const fs = require("node:fs");
const path = require("node:path");
const base = path.resolve(__dirname, "../..");
const plan = JSON.parse(fs.readFileSync(path.join(base, "pg-plan.json"), "utf8"));
const counter = path.join(base, "pg-calls");
class Client {
  constructor(options) { this.options = options; }
  async connect() {
    const calls = Number(fs.readFileSync(counter, "utf8") || "0") + 1;
    fs.writeFileSync(counter, String(calls));
    fs.writeFileSync(counter + ".url", this.options.connectionString);
    fs.writeFileSync(counter + ".env", JSON.stringify({ PGHOST: process.env.PGHOST ?? null, NODE_ENV: process.env.NODE_ENV ?? null }));
    if (calls <= (plan.failures ?? 0)) throw new Error(plan.message ?? "connect ECONNREFUSED 127.0.0.1:5433");
  }
  async query(text, values) {
    fs.writeFileSync(counter + ".query", JSON.stringify({ text, values }));
    return { rows: plan.rows ?? [] };
  }
  async end() {}
}
module.exports = { Client };
`;

const FAKE_PROD_SERVER = `import { createServer } from "node:http";
import { writeFileSync } from "node:fs";
import { resolve } from "node:path";

export const trustProxy = process.env.VINEXT_TRUST_PROXY === "1";

export async function startProdServer(options) {
  const cw = await import("cloudflare:workers");
  const base = resolve(options.outDir, "../../..");
  writeFileSync(
    resolve(base, "server-boot.json"),
    JSON.stringify({
      options,
      trustProxy,
      env: {
        NODE_ENV: process.env.NODE_ENV,
        VERTEX_SELF_HOSTED_ORIGIN: process.env.VERTEX_SELF_HOSTED_ORIGIN,
        VERTEX_WEB_DB_POOL: process.env.VERTEX_WEB_DB_POOL,
        VERTEX_WEB_DB_POOL_MAX: process.env.VERTEX_WEB_DB_POOL_MAX,
        VINEXT_TRUST_PROXY: process.env.VINEXT_TRUST_PROXY,
        VINEXT_TRUSTED_HOSTS: process.env.VINEXT_TRUSTED_HOSTS,
        INHERITED_HOST_VAR: process.env.INHERITED_HOST_VAR ?? null,
      },
      cwEnvAppUrl: cw.env.APP_URL,
      cwEnvOrigin: cw.env.VERTEX_SELF_HOSTED_ORIGIN,
      cwTracing: cw.tracing === undefined ? "undefined" : "defined",
      cwSymbolCleaned: globalThis[Symbol.for("vertex.quantvps.cloudflare-workers-shim")] === undefined,
    })
  );
  globalThis.__VERTEX_CLOSE_DB_POOLS__ = async () => {
    writeFileSync(resolve(base, "pools-closed.txt"), "closed");
  };
  let innerHits = 0;
  const server = createServer((req, res) => {
    innerHits += 1;
    writeFileSync(resolve(base, "inner-hits.txt"), String(innerHits));
    if (req.url === "/leak-test") {
      console.error("secret leak " + cw.env.VERTEX_ORDER_BRIDGE_TOKEN + " and " + cw.env.DATABASE_URL);
      console.error("-----BEGIN PRIVATE KEY-----\\nSUPER_SECRET_PEM\\n-----END PRIVATE KEY-----");
      res.writeHead(200, { "content-type": "text/plain" });
      res.end("ok");
      return;
    }
    if (req.url === "/wait-until-reject") {
      cw.waitUntil(Promise.reject(new Error("bg failure " + cw.env.VERTEX_ORDER_BRIDGE_TOKEN)));
      res.writeHead(200, { "content-type": "text/plain" });
      res.end("scheduled");
      return;
    }
    if (req.url === "/dashboard") {
      res.writeHead(307, { location: "/sign-in" });
      res.end();
      return;
    }
    res.writeHead(200, { "content-type": "text/plain" });
    res.end("hello:" + req.headers.host);
  });
  await new Promise((resolveListen) => server.listen(options.port, options.host, resolveListen));
  const addr = server.address();
  return { server, port: addr.port };
}
`;

const temps: string[] = [];
afterEach(() => {
  for (const dir of temps.splice(0)) {
    rmSync(dir, { force: true, recursive: true });
  }
});

const write = (filePath: string, text: string, mode = 0o644): void => {
  mkdirSync(join(filePath, ".."), { recursive: true });
  writeFileSync(filePath, text);
  chmodSync(filePath, mode);
};

const bindingsText = (overrides: Record<string, string | undefined> = {}) =>
  Object.entries({
    APP_ENV: "development",
    APP_URL: ORIGIN,
    BETTER_AUTH_SECRET: "b".repeat(40),
    BETTER_AUTH_URL: ORIGIN,
    CONTACT_THROTTLE_SECRET: "c".repeat(40),
    DATABASE_PROVIDER: "postgres",
    DATABASE_URL: WEB_URL,
    EMAIL_PROVIDER: "disabled",
    EMAIL_TRANSPORT: "disabled",
    VERTEX_ORDER_BRIDGE_TOKEN: EXTRA_SECRET,
    ...overrides,
  })
    .filter((entry): entry is [string, string] => entry[1] !== undefined)
    .map(([key, value]) => `${key}=${value}`)
    .join("\n");

const fakeRelease = (
  bindings: string,
  plan: Record<string, unknown> = { rows: [LEAST_PRIVILEGE_ROW] }
) => {
  const base = mkdtempSync(join(tmpdir(), "vertex-run-server-"));
  temps.push(base);
  write(
    join(base, "infra/quant-vps/web/run-server.mjs"),
    readFileSync(runner, "utf8")
  );
  write(join(base, "state/.prod.vars"), bindings, 0o600);
  write(join(base, "RELEASE_SHA"), `${"a".repeat(40)}\n`);
  write(join(base, "apps/web/dist/server/index.js"), "export default {};");
  mkdirSync(join(base, "apps/web/dist/client"), { recursive: true });
  write(
    join(base, "node_modules/pg/package.json"),
    '{"name":"pg","main":"index.js"}'
  );
  write(join(base, "node_modules/pg/index.js"), FAKE_PG);
  write(
    join(base, "node_modules/vinext/dist/server/prod-server.js"),
    FAKE_PROD_SERVER
  );
  write(join(base, "pg-plan.json"), JSON.stringify(plan));
  write(join(base, "pg-calls"), "");
  return base;
};

const runSync = (
  base: string,
  env: Record<string, string> = {},
  asRoot = false
) => {
  const cmd = [
    process.execPath,
    join(base, "infra/quant-vps/web/run-server.mjs"),
  ];
  const [command = "", ...args] = asRoot ? ["unshare", "-r", ...cmd] : cmd;
  const result = spawnSync(command, args, {
    encoding: "utf8",
    env: {
      INHERITED_HOST_VAR: "should-not-leak",
      PATH: process.env["PATH"] ?? "/usr/bin:/bin",
      PGHOST: "evil.invalid",
      VERTEX_WEB_PORT: "0",
      VERTEX_WEB_STATE_DIR: join(base, "state"),
      ...env,
    },
    timeout: 20_000,
  });
  return {
    calls: Number(readFileSync(join(base, "pg-calls"), "utf8") || "0"),
    output: `${result.stdout}\n${result.stderr}`,
    status: result.status,
  };
};

const startServer = async (base: string, env: Record<string, string> = {}) => {
  const child = spawn(
    process.execPath,
    [join(base, "infra/quant-vps/web/run-server.mjs")],
    {
      env: {
        INHERITED_HOST_VAR: "should-not-leak",
        PATH: process.env["PATH"] ?? "/usr/bin:/bin",
        PGHOST: "evil.invalid",
        VERTEX_WEB_PORT: "0",
        VERTEX_WEB_STATE_DIR: join(base, "state"),
        ...env,
      },
      stdio: ["ignore", "pipe", "pipe"],
    }
  );
  let output = "";
  const ready = await new Promise<{ port: number }>((resolveReady, reject) => {
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      reject(new Error(`Server did not become ready:\n${output}`));
    }, 15_000);
    const onData = (chunk: Buffer) => {
      output += chunk.toString("utf8");
      const match =
        /VERTEX_WEB_SERVER_READY host=127\.0\.0\.1 port=(\d+) db_pool=pg\.Pool pool_max=(\d+)/u.exec(
          output
        );
      if (match?.[1]) {
        clearTimeout(timer);
        resolveReady({ port: Number(match[1]) });
      }
    };
    child.stdout.on("data", onData);
    child.stderr.on("data", onData);
    child.on("exit", (code) => {
      clearTimeout(timer);
      reject(new Error(`Server exited early (${code}):\n${output}`));
    });
  });

  const stop = async () => {
    const exited = new Promise<number | null>((resolveExit) => {
      child.once("exit", (code) => resolveExit(code));
    });
    child.kill("SIGTERM");
    const code = await exited;
    return { code, output };
  };

  return { getOutput: () => output, port: ready.port, stop };
};

const httpGet = (
  port: number,
  path: string,
  headers: Record<string, string> = {}
): Promise<{ status: number; body: string }> =>
  new Promise((resolveResponse, reject) => {
    const req = httpRequest(
      { headers, host: "127.0.0.1", method: "GET", path, port },
      (res) => {
        let body = "";
        res.setEncoding("utf8");
        res.on("data", (chunk: string) => {
          body += chunk;
        });
        res.on("end", () => {
          resolveResponse({ body, status: res.statusCode ?? 0 });
        });
      }
    );
    req.on("error", reject);
    req.end();
  });

const canRunAsRoot =
  spawnSync("unshare", ["-r", "true"], { encoding: "utf8" }).status === 0;

describe("run-server.mjs", () => {
  it("enforces ROLE_QUERY, sanitizes env, enforces Host & /__debug, scrubs logs, handles waitUntil rejections, and shuts down cleanly", async () => {
    const base = fakeRelease(bindingsText());
    const srv = await startServer(base);
    try {
      // Verify no .dev.vars was written to disk.
      expect(existsSync(join(base, "apps/web/dist/server/.dev.vars"))).toBe(
        false
      );

      // Verify sanitized env & cloudflare:workers shim.
      const boot = JSON.parse(
        readFileSync(join(base, "server-boot.json"), "utf8")
      ) as {
        trustProxy: boolean;
        env: Record<string, string | null>;
        cwEnvAppUrl: string;
        cwEnvOrigin: string;
        cwTracing: string;
        cwSymbolCleaned: boolean;
      };
      expect(boot.trustProxy).toBe(true);
      expect(boot.env["NODE_ENV"]).toBe("production");
      expect(boot.env["VERTEX_SELF_HOSTED_ORIGIN"]).toBe(ORIGIN);
      expect(boot.env["VERTEX_WEB_DB_POOL"]).toBe("1");
      expect(boot.env["VERTEX_WEB_DB_POOL_MAX"]).toBe("12");
      expect(boot.env["VINEXT_TRUST_PROXY"]).toBe("1");
      expect(boot.env["VINEXT_TRUSTED_HOSTS"]).toBe("vertex.example.test:3451");
      expect(boot.env["INHERITED_HOST_VAR"]).toBeNull();
      expect(boot.cwEnvAppUrl).toBe(ORIGIN);
      expect(boot.cwEnvOrigin).toBe(ORIGIN);
      expect(boot.cwTracing).toBe("undefined");
      expect(boot.cwSymbolCleaned).toBe(true);

      // Verify PGHOST was cleared before checkDatabaseRole().
      const pgEnv = JSON.parse(
        readFileSync(join(base, "pg-calls.env"), "utf8")
      ) as { PGHOST: string | null };
      expect(pgEnv.PGHOST).toBeNull();

      // Verify ROLE_QUERY checks both current_user and session_user.
      const query = JSON.parse(
        readFileSync(join(base, "pg-calls.query"), "utf8")
      ) as { text: string; values: string[] };
      expect(query.values).toEqual(["vertex_web"]);
      expect(query.text).toContain("current_user = $1 as matches");
      expect(query.text).toContain("session_user = $1 as session_matches");

      // Allowed loopback Host succeeds.
      const okLoopback = await httpGet(srv.port, "/");
      expect(okLoopback.status).toBe(200);

      // Allowed exact tailnet Host (case-insensitive) succeeds.
      const okOrigin = await httpGet(srv.port, "/dashboard", {
        Host: "VERTEX.EXAMPLE.TEST:3451",
      });
      expect(okOrigin.status).toBe(307);

      const hitsBeforeReject = Number(
        readFileSync(join(base, "inner-hits.txt"), "utf8")
      );

      // Bare hostname (missing :3451) and foreign Host are rejected with 403 and NEVER reach vinext.
      for (const badHost of ["vertex.example.test", "evil.example.test:3451"]) {
        const res = await httpGet(srv.port, "/", { Host: badHost });
        expect(res.status).toBe(403);
      }

      // Normalized /__debug paths return 404 and NEVER reach vinext; malformed URI returns 400.
      for (const debugPath of [
        "/__debug",
        "/__debug/worker",
        "//__debug",
        "/%5f%5fdebug",
        "/%2f__debug",
        "/%5c__debug",
        "/a/../__debug",
      ]) {
        const res = await httpGet(srv.port, debugPath);
        expect(res.status).toBe(404);
      }
      const badEncoding = await httpGet(srv.port, "/%E0%A4%A");
      expect(badEncoding.status).toBe(400);

      // Confirm rejected requests did NOT invoke vinext's inner handler.
      expect(Number(readFileSync(join(base, "inner-hits.txt"), "utf8"))).toBe(
        hitsBeforeReject
      );

      // Trigger in-process console.error secret & PEM leaks and waitUntil rejection.
      const leakRes = await httpGet(srv.port, "/leak-test");
      expect(leakRes.status).toBe(200);
      const waitRes = await httpGet(srv.port, "/wait-until-reject");
      expect(waitRes.status).toBe(200);

      // Process stays alive after waitUntil rejection.
      const stillAlive = await httpGet(srv.port, "/");
      expect(stillAlive.status).toBe(200);
    } finally {
      const stopped = await srv.stop();
      expect(stopped.code).toBe(0);
      expect(stopped.output).toContain(
        "VERTEX_WEB_DATABASE_READY role=vertex_web attempts=1"
      );
      expect(stopped.output).toContain("VERTEX_WEB_SERVER_STOPPED");
      expect(stopped.output).toContain(
        "VERTEX_WEB_WAIT_UNTIL_ERROR bg failure [redacted]"
      );
      expect(stopped.output).toContain("GET / 200");
      expect(stopped.output).not.toContain(EXTRA_SECRET);
      expect(stopped.output).not.toContain(PASSWORD);
      expect(stopped.output).not.toContain("SUPER_SECRET_PEM");
      expect(readFileSync(join(base, "pools-closed.txt"), "utf8")).toBe(
        "closed"
      );
    }
  });

  it("runs under APP_ENV=production only with self-hosted endpoint and privileged roles", async () => {
    const production = {
      APP_ENV: "production",
      DATABASE_PRIVILEGED_ROLES: "vertex_research",
      DATABASE_SELF_HOSTED_ENDPOINT: "127.0.0.1:5433",
      VERTEX_WEB_DB_POOL_MAX: "16",
    };
    const goodBase = fakeRelease(bindingsText(production));
    const srv = await startServer(goodBase);
    const stopped = await srv.stop();
    expect(stopped.code).toBe(0);
    expect(stopped.output).toContain("pool_max=16");

    for (const overrides of [
      { ...production, DATABASE_SELF_HOSTED_ENDPOINT: undefined },
      { ...production, DATABASE_SELF_HOSTED_ENDPOINT: "127.0.0.1:5432" },
      { ...production, DATABASE_PRIVILEGED_ROLES: undefined },
    ]) {
      const result = runSync(fakeRelease(bindingsText(overrides)));
      expect(result.status).not.toBe(0);
      expect(result.output).toContain(
        "QuantVPS production bindings are incomplete or unsafe."
      );
      expect(result.calls).toBe(0);
    }
  });

  it.each([
    [{ APP_ENV: "test" }],
    [{ VERTEX_SELF_HOSTED_ORIGIN: ORIGIN }],
    [{ NODE_ENV: "development" }],
    [{ VERTEX_WEB_DB_POOL: "0" }],
    [{ VINEXT_TRUST_PROXY: "0" }],
    [{ VINEXT_TRUSTED_HOSTS: "*" }],
    [{ VERTEX_UI_LAB: "on" }],
    [{ DATABASE_PROVIDER: "planetscale" }],
    [{ BETTER_AUTH_URL: "https://other.example.test:3451" }],
  ])(
    "refuses unsafe or runner-owned bindings %j before any DB call",
    (overrides) => {
      const result = runSync(fakeRelease(bindingsText(overrides)));
      expect(result.status).not.toBe(0);
      expect(result.output).toContain(
        "QuantVPS production bindings are incomplete or unsafe."
      );
      expect(result.calls).toBe(0);
    }
  );

  it.each(["0", "17", "12.5", "abc"])(
    "refuses invalid VERTEX_WEB_DB_POOL_MAX=%s",
    (badMax) => {
      const result = runSync(
        fakeRelease(bindingsText({ VERTEX_WEB_DB_POOL_MAX: badMax }))
      );
      expect(result.status).not.toBe(0);
      expect(result.output).toContain(
        "VERTEX_WEB_DB_POOL_MAX must be an integer"
      );
      expect(result.calls).toBe(0);
    }
  );

  it.each([
    WEB_URL.replace("vertex_web", "vertex_research"),
    `postgresql://vertex_web:${PASSWORD}@[::1`,
    WEB_URL.replace("vertex_web", "postgres"),
    WEB_URL.replace("postgresql://", "http://"),
    WEB_URL.replace(":5433", ":5432"),
    WEB_URL.replace("127.0.0.1", "localhost"),
    `${WEB_URL}?user=vertex_research`,
    WEB_URL.replace("vertex_research_development", "other"),
  ])(
    "refuses invalid DATABASE_URL %s without printing password",
    (databaseUrl) => {
      const result = runSync(
        fakeRelease(bindingsText({ DATABASE_URL: databaseUrl }))
      );
      expect(result.status).not.toBe(0);
      expect(result.output).toContain("Unexpected local database binding.");
      expect(result.output).not.toContain(PASSWORD);
      expect(result.calls).toBe(0);
    }
  );

  it.each([
    [{ ...LEAST_PRIVILEGE_ROW, matches: false }, "not_web_role"],
    [{ ...LEAST_PRIVILEGE_ROW, session_matches: false }, "session_matches"],
    [{ ...LEAST_PRIVILEGE_ROW, superuser: true }, "superuser"],
    [{ ...LEAST_PRIVILEGE_ROW, create_role: null }, "create_role"],
    [
      {
        ...LEAST_PRIVILEGE_ROW,
        owns_database: true,
        owns_relation: true,
        role_member: true,
      },
      "owns_database,owns_relation,role_member",
    ],
  ])("refuses non-least-privilege ROLE_QUERY row %j", (row, reason) => {
    const result = runSync(fakeRelease(bindingsText(), { rows: [row] }));
    expect(result.status).not.toBe(0);
    expect(result.output).toContain(
      `VERTEX_WEB_DATABASE_ROLE_REFUSED ${reason}`
    );
  });

  it("refuses when ROLE_QUERY returns no row", () => {
    const result = runSync(fakeRelease(bindingsText(), { rows: [] }));
    expect(result.status).not.toBe(0);
    expect(result.output).toContain(
      "VERTEX_WEB_DATABASE_ROLE_REFUSED no_role_row"
    );
  });

  it.skipIf(!canRunAsRoot)(
    "enforces strict ROLE_QUERY even when run as root",
    () => {
      const ownerRow = {
        ...LEAST_PRIVILEGE_ROW,
        owns_database: true,
        owns_relation: true,
      };
      const strict = runSync(
        fakeRelease(bindingsText(), { rows: [ownerRow] }),
        {},
        true
      );
      expect(strict.status).not.toBe(0);
      expect(strict.output).toContain("VERTEX_WEB_DATABASE_ROLE_REFUSED");
    }
  );

  it("retries database startup and redacts password on timeout", () => {
    const base = fakeRelease(bindingsText(), {
      failures: 99,
      message: `password ${PASSWORD} rejected`,
    });
    const result = runSync(base, { VERTEX_WEB_DATABASE_WAIT_MS: "1000" });
    expect(result.status).not.toBe(0);
    expect(result.output).toMatch(
      /VERTEX_WEB_DATABASE_UNAVAILABLE after 2 attempts: password \[redacted\] rejected/u
    );
    expect(result.output).not.toContain(PASSWORD);
  });

  it("refuses unsafe .prod.vars metadata and missing dist/server/index.js", () => {
    const badPerm = fakeRelease(bindingsText());
    chmodSync(join(badPerm, "state/.prod.vars"), 0o640);
    expect(runSync(badPerm).output).toContain(
      "Private runtime file metadata is unsafe."
    );

    const missingBuild = fakeRelease(bindingsText());
    rmSync(join(missingBuild, "apps/web/dist/server/index.js"));
    const res = runSync(missingBuild);
    expect(res.status).not.toBe(0);
    expect(res.output).toContain(
      "VERTEX_WEB_SERVER_BUILD_MISSING dist/server/index.js"
    );
    expect(res.calls).toBe(0);
  });
});
