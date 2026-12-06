import { spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";

// Runs the real runner from a fake checkout: fake `pg` (packages/db/node_modules/pg) and a fake
// `vite` binary that records its arguments and environment instead of serving.
const runner = fileURLToPath(new URL("./run-preview.mjs", import.meta.url));
const ORIGIN = "https://vertex.example.test:3451";
const PASSWORD = "web-role-password-for-tests";
const WEB_URL = `postgresql://vertex_web:${PASSWORD}@127.0.0.1:5433/vertex_research_development`;
const LEAST_PRIVILEGE_ROW = {
  matches: true,
  superuser: false,
  create_role: false,
  create_database: false,
  replication: false,
  bypass_row_security: false,
  owns_database: false,
  owns_schema: false,
  owns_relation: false,
  owns_function: false,
  role_member: false,
};

const FAKE_PG = `"use strict";
const fs = require("node:fs");
const plan = JSON.parse(process.env.FAKE_PG ?? "{}");
const counter = process.env.FAKE_PG_COUNTER;
class Client {
  constructor(options) { this.options = options; }
  async connect() {
    const calls = Number(fs.readFileSync(counter, "utf8") || "0") + 1;
    fs.writeFileSync(counter, String(calls));
    fs.writeFileSync(counter + ".url", this.options.connectionString);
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

const FAKE_VITE = `import { writeFileSync } from "node:fs";
writeFileSync(new URL("../../../../../vite-call.json", import.meta.url), JSON.stringify({ argv: process.argv.slice(2), cwd: process.cwd(), env: process.env }));
`;

const temps: string[] = [];
afterEach(() => {
  for (const dir of temps.splice(0))
    rmSync(dir, { force: true, recursive: true });
});

const write = (path: string, text: string, mode = 0o644): void => {
  mkdirSync(join(path, ".."), { recursive: true });
  writeFileSync(path, text);
  chmodSync(path, mode);
};

const bindingsText = (overrides: Record<string, string | undefined> = {}) =>
  Object.entries({
    APP_ENV: "development",
    APP_URL: ORIGIN,
    BETTER_AUTH_URL: ORIGIN,
    BETTER_AUTH_SECRET: "b".repeat(40),
    CONTACT_THROTTLE_SECRET: "c".repeat(40),
    DATABASE_PROVIDER: "postgres",
    DATABASE_URL: WEB_URL,
    EMAIL_PROVIDER: "disabled",
    EMAIL_TRANSPORT: "disabled",
    ...overrides,
  })
    .filter((entry): entry is [string, string] => entry[1] !== undefined)
    .map(([key, value]) => `${key}=${value}`)
    .join("\n");

const fakeCheckout = (bindings: string) => {
  const base = mkdtempSync(join(tmpdir(), "vertex-run-preview-"));
  temps.push(base);
  write(
    join(base, "infra/quant-vps/web/run-preview.mjs"),
    readFileSync(runner, "utf8")
  );
  write(join(base, "private/basic-app-named/.prod.vars"), bindings, 0o600);
  write(join(base, "apps/web/dist/server/wrangler.json"), "{}");
  write(join(base, "apps/web/.wrangler/deploy/config.json"), "{}");
  write(join(base, "apps/web/node_modules/vite/bin/vite.js"), FAKE_VITE);
  write(join(base, "packages/db/package.json"), '{"name":"fake-db"}');
  write(
    join(base, "packages/db/node_modules/pg/package.json"),
    '{"name":"pg","main":"index.js"}'
  );
  write(join(base, "packages/db/node_modules/pg/index.js"), FAKE_PG);
  write(join(base, "pg-calls"), "");
  return base;
};

// `unshare -r` maps the test user to UID 0 in a user namespace, so the runner sees itself as root.
const canRunAsRoot =
  spawnSync("unshare", ["-r", "true"], { encoding: "utf8" }).status === 0;

const run = (
  base: string,
  plan: Record<string, unknown> = { rows: [LEAST_PRIVILEGE_ROW] },
  env: Record<string, string> = {},
  asRoot = false
) => {
  const runner = [
    process.execPath,
    join(base, "infra/quant-vps/web/run-preview.mjs"),
  ];
  const [command = "", ...args] = asRoot
    ? ["unshare", "-r", ...runner]
    : runner;
  const result = spawnSync(command, args, {
    encoding: "utf8",
    env: {
      PATH: process.env["PATH"] ?? "/usr/bin:/bin",
      FAKE_PG: JSON.stringify(plan),
      FAKE_PG_COUNTER: join(base, "pg-calls"),
      ...env,
    },
    timeout: 30_000,
  });
  return {
    status: result.status,
    output: `${result.stdout}\n${result.stderr}`,
    vite: existsSync(join(base, "vite-call.json"))
      ? (JSON.parse(readFileSync(join(base, "vite-call.json"), "utf8")) as {
          argv: string[];
          env: Record<string, string>;
        })
      : undefined,
    devVars: join(base, "apps/web/dist/server/.dev.vars"),
    calls: Number(readFileSync(join(base, "pg-calls"), "utf8") || "0"),
  };
};

describe("run-preview.mjs", () => {
  it("checks the web role, writes the bindings with the origin and starts vite preview", () => {
    const base = fakeCheckout(bindingsText());
    const result = run(base);
    expect(result.status, result.output).toBe(0);
    expect(result.output).toContain(
      "VERTEX_WEB_DATABASE_READY role=vertex_web attempts=1"
    );
    expect(result.output).toContain("VERTEX_WEB_PREVIEW_STARTING");
    expect(result.vite?.argv).toEqual([
      "preview",
      "--mode",
      "production",
      "--configLoader",
      "runner",
    ]);
    expect(result.vite?.env["NODE_ENV"]).toBe("production");
    expect(result.vite?.env["VERTEX_SELF_HOSTED_ORIGIN"]).toBe(ORIGIN);
    expect(result.vite?.env).not.toHaveProperty("FAKE_PG");
    // The bindings copy: the private file plus the runner-only origin binding, owner-only.
    expect(readFileSync(result.devVars, "utf8")).toBe(
      `${bindingsText()}\nVERTEX_SELF_HOSTED_ORIGIN=${ORIGIN}\n`
    );
    expect(statSync(result.devVars).mode % 0o1000).toBe(0o600);
    // No log file: stdout only.
    expect(existsSync(join(base, "private/basic-app-named/runtime.log"))).toBe(
      false
    );
    const query = JSON.parse(
      readFileSync(join(base, "pg-calls.query"), "utf8")
    ) as { text: string; values: string[] };
    expect(query.values).toEqual(["vertex_web"]);
    expect(query.text).toMatch(
      /from pg_roles r where r\.rolname = current_user/
    );
    expect(readFileSync(join(base, "pg-calls.url"), "utf8")).toBe(WEB_URL);
  });

  it("runs under APP_ENV=production only with the self-hosted endpoint and privileged roles", () => {
    const production = {
      APP_ENV: "production",
      DATABASE_SELF_HOSTED_ENDPOINT: "127.0.0.1:5433",
      DATABASE_PRIVILEGED_ROLES: "vertex_research",
    };
    expect(run(fakeCheckout(bindingsText(production))).status).toBe(0);
    for (const overrides of [
      { ...production, DATABASE_SELF_HOSTED_ENDPOINT: undefined },
      { ...production, DATABASE_SELF_HOSTED_ENDPOINT: "127.0.0.1:5432" },
      { ...production, DATABASE_PRIVILEGED_ROLES: undefined },
    ]) {
      const result = run(fakeCheckout(bindingsText(overrides)));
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
    [{ VERTEX_UI_LAB: "on" }],
    [{ DATABASE_PROVIDER: "planetscale" }],
    [{ BETTER_AUTH_URL: "https://other.example.test:3451" }],
  ])("refuses unsafe bindings %j before any database call", (overrides) => {
    const result = run(fakeCheckout(bindingsText(overrides)));
    expect(result.status).not.toBe(0);
    expect(result.output).toContain(
      "QuantVPS production bindings are incomplete or unsafe."
    );
    expect(result.calls).toBe(0);
    expect(result.vite).toBeUndefined();
  });

  it.each([
    // The database owner login is always refused.
    WEB_URL.replace("vertex_web", "vertex_research"),
    // An unparseable URL: the error must not print it (it holds the password).
    `postgresql://vertex_web:${PASSWORD}@[::1`,
    WEB_URL.replace("vertex_web", "postgres"),
    WEB_URL.replace(":5433", ":5432"),
    WEB_URL.replace("127.0.0.1", "localhost"),
    `${WEB_URL}?user=vertex_research`,
    WEB_URL.replace("vertex_research_development", "other"),
  ])("refuses the database binding %s", (databaseUrl) => {
    const result = run(
      fakeCheckout(bindingsText({ DATABASE_URL: databaseUrl }))
    );
    expect(result.status).not.toBe(0);
    expect(result.output).toContain("Unexpected local database binding.");
    expect(result.output).not.toContain(PASSWORD);
    expect(result.calls).toBe(0);
  });

  it.skipIf(!canRunAsRoot)(
    "refuses the owner login and any privileged role even when run as root",
    () => {
      const ownerUrl = WEB_URL.replace("vertex_web", "vertex_research");
      const ownerRow = {
        ...LEAST_PRIVILEGE_ROW,
        owns_database: true,
        owns_relation: true,
      };
      const asRoot = run(
        fakeCheckout(bindingsText({ DATABASE_URL: ownerUrl })),
        { rows: [ownerRow] },
        {},
        true
      );
      expect(asRoot.status, asRoot.output).not.toBe(0);
      expect(asRoot.output).toContain("Unexpected local database binding.");
      expect(asRoot.output).not.toContain("VERTEX_WEB_DATABASE_ROLE_WARNING");
      expect(asRoot.output).not.toContain(PASSWORD);
      expect(asRoot.calls).toBe(0);
      expect(existsSync(asRoot.devVars)).toBe(false);
      expect(asRoot.vite).toBeUndefined();
      // As root with the web login, the role check stays strict.
      const strict = run(
        fakeCheckout(bindingsText()),
        { rows: [ownerRow] },
        {},
        true
      );
      expect(strict.status).not.toBe(0);
      expect(strict.output).toContain("VERTEX_WEB_DATABASE_ROLE_REFUSED");
      expect(strict.output).not.toContain("VERTEX_WEB_DATABASE_ROLE_WARNING");
      expect(strict.vite).toBeUndefined();
      // Root with another privileged login is still refused before any database call.
      const other = run(
        fakeCheckout(
          bindingsText({
            DATABASE_URL: WEB_URL.replace("vertex_web", "postgres"),
          })
        ),
        { rows: [ownerRow] },
        {},
        true
      );
      expect(other.status).not.toBe(0);
      expect(other.output).toContain("Unexpected local database binding.");
      expect(other.calls).toBe(0);
    }
  );

  it("refuses a login role that owns or administers the database, without exposing the bindings", () => {
    const base = fakeCheckout(bindingsText());
    const result = run(base, {
      rows: [
        {
          ...LEAST_PRIVILEGE_ROW,
          owns_relation: true,
          owns_database: true,
          role_member: true,
        },
      ],
    });
    expect(result.status).not.toBe(0);
    expect(result.output).toContain(
      "VERTEX_WEB_DATABASE_ROLE_REFUSED owns_database,owns_relation,role_member"
    );
    expect(existsSync(result.devVars)).toBe(false);
    expect(result.vite).toBeUndefined();
  });

  it.each([
    [{ ...LEAST_PRIVILEGE_ROW, matches: false }, "not_web_role"],
    [{ ...LEAST_PRIVILEGE_ROW, superuser: true }, "superuser"],
    [{ ...LEAST_PRIVILEGE_ROW, create_role: null }, "create_role"],
  ])("refuses the role row %j", (row, reason) => {
    const result = run(fakeCheckout(bindingsText()), { rows: [row] });
    expect(result.status).not.toBe(0);
    expect(result.output).toContain(
      `VERTEX_WEB_DATABASE_ROLE_REFUSED ${reason}`
    );
  });

  it("refuses when the role query returns no row", () => {
    const result = run(fakeCheckout(bindingsText()), { rows: [] });
    expect(result.output).toContain(
      "VERTEX_WEB_DATABASE_ROLE_REFUSED no_role_row"
    );
  });

  it("waits for PostgreSQL and retries every 2 s", () => {
    const result = run(fakeCheckout(bindingsText()), {
      failures: 2,
      rows: [LEAST_PRIVILEGE_ROW],
    });
    expect(result.status, result.output).toBe(0);
    expect(result.output).toContain(
      "VERTEX_WEB_DATABASE_READY role=vertex_web attempts=3"
    );
  });

  it("gives up after the wait and redacts the password from the error", () => {
    const base = fakeCheckout(bindingsText());
    const result = run(
      base,
      { failures: 99, message: `password ${PASSWORD} rejected` },
      { VERTEX_WEB_DATABASE_WAIT_MS: "1000" }
    );
    expect(result.status).not.toBe(0);
    expect(result.output).toMatch(
      /VERTEX_WEB_DATABASE_UNAVAILABLE after 2 attempts: password \[redacted\] rejected/
    );
    expect(result.output).not.toContain(PASSWORD);
    expect(result.vite).toBeUndefined();
  });

  it("refuses a private bindings file that is not owner-only", () => {
    const base = fakeCheckout(bindingsText());
    chmodSync(join(base, "private/basic-app-named/.prod.vars"), 0o640);
    const result = run(base);
    expect(result.status).not.toBe(0);
    expect(result.output).toContain("Private runtime file metadata is unsafe.");
  });

  it("refuses a missing build output", () => {
    const base = fakeCheckout(bindingsText());
    rmSync(join(base, "apps/web/.wrangler/deploy/config.json"));
    const result = run(base);
    expect(result.output).toContain(
      "VERTEX_WEB_PREVIEW_BUILD_MISSING .wrangler/deploy/config.json"
    );
    expect(result.calls).toBe(0);
  });
});
