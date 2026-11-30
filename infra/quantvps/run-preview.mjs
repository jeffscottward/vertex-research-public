// QuantVPS production serve for vertex-web (audit P0-1). Replaces the development
// runner (`private/basic-app-named/run.mjs`, `vinext dev`): this runs `vite preview`
// on the prebuilt Worker (apps/web/dist, from `vinext build`), so there is no Vite
// error overlay, no HMR socket and no /@fs asset path.
//
// Route: browser -> vertex-web-tailnet Caddy (https://<VERTEX_TAILNET_HOST>:3451,
// keeps Host, sets X-Forwarded-Proto: https, rejects foreign Origin) -> 127.0.0.1:3450.
// APP_URL and BETTER_AUTH_URL are that tailnet origin, so auth links (password reset,
// verification) and same-origin checks use it.
//
// Unit: infra/quantvps/vertex-web.service runs this as the non-login user vertex-web
// from /opt/vertex-web/app (roadmap P0-2). The service user owns only
// private/basic-app-named (its state) and the bindings copy in dist/server.
//
// APP_ENV is "development" or "production". Under production, packages/config
// applies its self-hosted profile: the database is the local container on the
// exact loopback endpoint DATABASE_SELF_HOSTED_ENDPOINT=127.0.0.1:5433, and the
// runner adds the VERTEX_SELF_HOSTED_ORIGIN binding that the profile requires.
// The bundle itself is always a production build (NODE_ENV=production).
//
// Database: before `vite preview` starts, the runner waits up to 120 s for
// PostgreSQL to answer a query, and it refuses to start when the login role
// is a superuser, owns the database or any object in it, can create roles or
// databases, bypasses row security, or is a member of another role. The web
// app logs in as the least-privilege role vertex_web. Only the legacy root unit
// (the old tree, the rollback route) may still log in as the owner vertex_research,
// with a VERTEX_WEB_DATABASE_ROLE_WARNING line.
//
// Logs: stdout only (journald keeps them). There is no log file.
//
// Bindings: private/basic-app-named/.prod.vars (owner-only, 0600). The runner
// validates it and writes it to apps/web/dist/server/.dev.vars (0600), where
// `vite preview` reads Worker bindings. The host environment is not forwarded.
import { spawn } from "node:child_process";
import {
  closeSync,
  constants,
  existsSync,
  fstatSync,
  openSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { parseEnv } from "node:util";

process.umask(0o077);
const root = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const directory = join(root, "private/basic-app-named");
const web = join(root, "apps/web");
const WEB_ROLE = "vertex_web";
const OWNER_ROLE = "vertex_research";
const DATABASE_ENDPOINT = "127.0.0.1:5433";
const DATABASE_WAIT_MS = Number(
  process.env.VERTEX_WEB_DATABASE_WAIT_MS ?? "120000"
);

const privateRead = (path) => {
  // biome-ignore lint/suspicious/noBitwiseOperators: POSIX open flags are combined as a bit mask.
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const stats = fstatSync(fd);
    if (
      !stats.isFile() ||
      stats.uid !== process.getuid() ||
      stats.nlink !== 1 ||
      // biome-ignore lint/suspicious/noBitwiseOperators: POSIX permission bits are extracted with a bit mask.
      (stats.mode & 0o777) !== 0o600 ||
      stats.size > 131_072
    ) {
      throw new Error("Private runtime file metadata is unsafe.");
    }
    return readFileSync(fd, "utf8");
  } finally {
    closeSync(fd);
  }
};

const bindingsText = privateRead(join(directory, ".prod.vars"));
const bindings = parseEnv(bindingsText);
// The real tailnet origin is server-side config (APP_URL in the private .prod.vars), never
// committed: an https origin on port 3451 with no path.
const origin = bindings.APP_URL ?? "";
if (!/^https:\/\/[a-z0-9.-]+:3451$/u.test(origin)) {
  throw new Error(
    "QuantVPS APP_URL must be the https tailnet origin on port 3451."
  );
}
const required = [
  "DATABASE_URL",
  "BETTER_AUTH_SECRET",
  "CONTACT_THROTTLE_SECRET",
];
const emailDisabled =
  bindings.EMAIL_PROVIDER === "disabled" &&
  bindings.EMAIL_TRANSPORT === "disabled";
// Real delivery through Resend (send-only key), with no local preview binding.
const emailResend =
  bindings.EMAIL_PROVIDER === "resend" &&
  bindings.EMAIL_TRANSPORT === "resend" &&
  /^re_[A-Za-z0-9_]{20,}$/u.test(bindings.RESEND_API_KEY ?? "") &&
  Boolean(bindings.EMAIL_FROM);
const production = bindings.APP_ENV === "production";
if (
  required.some((key) => !bindings[key]) ||
  !(bindings.APP_ENV === "development" || production) ||
  bindings.APP_URL !== origin ||
  bindings.BETTER_AUTH_URL !== origin ||
  bindings.DATABASE_PROVIDER !== "postgres" ||
  // Only this runner sets the self-hosted origin binding (packages/config self-hosted profile).
  "VERTEX_SELF_HOSTED_ORIGIN" in bindings ||
  (production &&
    (bindings.DATABASE_SELF_HOSTED_ENDPOINT !== DATABASE_ENDPOINT ||
      !bindings.DATABASE_PRIVILEGED_ROLES)) ||
  bindings.DEV_EMAIL_PREVIEW_ENDPOINT ||
  bindings.DEV_EMAIL_PREVIEW_KEY ||
  bindings.E2E_FIXTURES ||
  // The UI lab (/lab, dummy data) is development-only. Under APP_ENV=production the env
  // schema refuses it too; the runner refuses any value other than "off" in both modes.
  (bindings.VERTEX_UI_LAB ?? "off") !== "off" ||
  !(emailDisabled || emailResend)
) {
  throw new Error("QuantVPS production bindings are incomplete or unsafe.");
}
let databaseUrl;
try {
  databaseUrl = new URL(bindings.DATABASE_URL);
} catch {
  // The URL holds the password; never let the parse error print it.
  throw new Error("Unexpected local database binding.");
}
// The service user vertex-web must log in as vertex_web. The legacy root unit (the old tree
// in the home folder, kept as the rollback route until it is removed) still logs in as the
// database owner; it starts with a warning instead of a refusal.
const legacyOwnerLogin =
  process.getuid() === 0 && databaseUrl.username === OWNER_ROLE;
if (
  `${databaseUrl.hostname}:${databaseUrl.port}` !== DATABASE_ENDPOINT ||
  databaseUrl.pathname !== "/vertex_research_development" ||
  !(databaseUrl.username === WEB_ROLE || legacyOwnerLogin) ||
  databaseUrl.search !== ""
) {
  throw new Error("Unexpected local database binding.");
}

const secretValues = [
  ...new Set([
    ...required.map((key) => bindings[key]),
    bindings.RESEND_API_KEY,
    bindings.OPENROUTER_API_KEY,
    bindings.QUANTDATA_API_KEY,
    bindings.VERTEX_DEPLOY_STATUS_TOKEN,
    databaseUrl.password,
    decodeURIComponent(databaseUrl.password),
  ]),
]
  .filter((value) => value && value.length >= 8)
  .sort((a, b) => b.length - a.length);
const scrub = (line) => {
  let text = line.replace(/\u001b\[[0-9;]*[A-Za-z]/gu, "");
  for (const secret of secretValues)
    text = text.split(secret).join("[redacted]");
  text = text.replace(
    /(?:postgres(?:ql)?|https?):\/\/[^\s/@]+:[^\s/@]+@[^\s]*/giu,
    "[credential-bearing URL redacted]"
  );
  if (/(?:authorization|set-cookie|cookie)\s*[:=]/iu.test(text))
    return "[credential-bearing header redacted]";
  if (/-----BEGIN|-----END|PRIVATE KEY/iu.test(text))
    return "[certificate or key material redacted]";
  return text.slice(0, 16_384);
};
const emit = (text) => {
  process.stdout.write(`${scrub(text)}\n`);
};

// `vite preview` reads Worker bindings from the build output's .dev.vars. It finds
// the output config through apps/web/.wrangler/deploy/config.json, which
// `vinext build` writes; a deploy must copy that file together with dist/.
const outputBindings = join(web, "dist/server/.dev.vars");
for (const output of [
  "dist/server/wrangler.json",
  ".wrangler/deploy/config.json",
]) {
  if (!existsSync(join(web, output))) {
    emit(`VERTEX_WEB_PREVIEW_BUILD_MISSING ${output}`);
    throw new Error("The production build output is missing.");
  }
}

// One row about the login role; every true flag except "matches" is a reason to refuse.
const ROLE_QUERY = `select current_user = $1 as matches,
  r.rolsuper as superuser, r.rolcreaterole as create_role, r.rolcreatedb as create_database,
  r.rolreplication as replication, r.rolbypassrls as bypass_row_security,
  exists (select 1 from pg_database d where d.datname = current_database() and d.datdba = r.oid) as owns_database,
  exists (select 1 from pg_namespace n where n.nspowner = r.oid) as owns_schema,
  exists (select 1 from pg_class c where c.relowner = r.oid) as owns_relation,
  exists (select 1 from pg_proc p where p.proowner = r.oid) as owns_function,
  exists (select 1 from pg_auth_members m where m.member = r.oid) as role_member
from pg_roles r where r.rolname = current_user`;

// Waits until PostgreSQL answers (a TCP connect alone succeeds through the Docker port proxy
// before the database accepts queries), then checks the login role.
const checkDatabaseRole = async () => {
  const { Client } = createRequire(join(root, "packages/db/package.json"))(
    "pg"
  );
  const waitMs = Number.isFinite(DATABASE_WAIT_MS)
    ? Math.min(Math.max(DATABASE_WAIT_MS, 1000), 120_000)
    : 120_000;
  const deadline = Date.now() + waitMs;
  for (let attempt = 1; ; attempt += 1) {
    const client = new Client({
      connectionString: bindings.DATABASE_URL,
      connectionTimeoutMillis: 5000,
      query_timeout: 10_000,
    });
    let row;
    try {
      await client.connect();
      row = (await client.query(ROLE_QUERY, [databaseUrl.username])).rows[0];
    } catch (error) {
      if (Date.now() >= deadline) {
        emit(
          `VERTEX_WEB_DATABASE_UNAVAILABLE after ${attempt} attempts: ${String(error?.message ?? error)}`
        );
        throw new Error("PostgreSQL did not answer.");
      }
      await sleep(2000);
      continue;
    } finally {
      await client.end().catch(() => undefined);
    }
    const reasons =
      row === undefined
        ? ["no_role_row"]
        : Object.entries(row)
            .filter(([name, value]) =>
              name === "matches" ? value !== true : value !== false
            )
            .map(([name]) => (name === "matches" ? "not_web_role" : name));
    if (reasons.length > 0 && legacyOwnerLogin) {
      emit(
        `VERTEX_WEB_DATABASE_ROLE_WARNING legacy root unit logs in as ${OWNER_ROLE}: ${reasons.join(",")}`
      );
    } else if (reasons.length > 0) {
      emit(`VERTEX_WEB_DATABASE_ROLE_REFUSED ${reasons.join(",")}`);
      throw new Error("The database login role is not least-privilege.");
    }
    emit(
      `VERTEX_WEB_DATABASE_READY role=${databaseUrl.username} attempts=${attempt}`
    );
    return;
  }
};
await checkDatabaseRole();

writeFileSync(
  outputBindings,
  `${bindingsText.replace(/\n?$/u, "\n")}VERTEX_SELF_HOSTED_ORIGIN=${origin}\n`,
  { flag: "w", mode: 0o600 }
);

const environment = {
  BROWSER: "none",
  CLOUDFLARE_INCLUDE_PROCESS_ENV: "false",
  CLOUDFLARE_LOAD_DEV_VARS_FROM_DOT_ENV: "false",
  HOME: join(directory, "home"),
  HOST: "127.0.0.1",
  LANG: "C.UTF-8",
  MINIFLARE_REGISTRY_PATH: join(directory, "registry"),
  NO_COLOR: "1",
  NODE_ENV: "production",
  PATH: `${dirname(process.execPath)}:/usr/bin:/bin`,
  PORT: "3450",
  TMPDIR: join(directory, "tmp"),
  TZ: "UTC",
  VERTEX_SELF_HOSTED_ORIGIN: origin,
  WRANGLER_REGISTRY_PATH: join(directory, "registry"),
  WRANGLER_SEND_METRICS: "false",
  X_LOCAL_EXPLORER: "false",
  X_LOCAL_OBSERVABILITY: "false",
  XDG_CACHE_HOME: join(directory, "cache"),
  XDG_CONFIG_HOME: join(directory, "config"),
};
const child = spawn(
  process.execPath,
  [
    join(web, "node_modules/vite/bin/vite.js"),
    "preview",
    "--mode",
    "production",
    // The default loader writes the bundled config to node_modules/.vite-temp; the runtime tree
    // is read-only to the service user, so load it with the module runner instead.
    "--configLoader",
    "runner",
  ],
  {
    cwd: web,
    env: environment,
    shell: false,
    stdio: ["ignore", "pipe", "pipe"],
  }
);
for (const stream of [child.stdout, child.stderr]) {
  stream.setEncoding("utf8");
  let buffered = "";
  let privateBlock = false;
  stream.on("data", (data) => {
    buffered += data;
    let end = buffered.indexOf("\n");
    while (end >= 0) {
      const line = buffered.slice(0, end);
      buffered = buffered.slice(end + 1);
      if (line.includes("-----BEGIN")) privateBlock = true;
      if (privateBlock) {
        if (line.includes("-----END")) privateBlock = false;
      } else {
        emit(line);
      }
      end = buffered.indexOf("\n");
    }
    if (buffered.length > 32_768) {
      buffered = "";
      emit("[oversize process-output line withheld]");
    }
  });
  stream.on("end", () => {
    if (buffered && !privateBlock) emit(buffered);
  });
}
for (const signal of ["SIGTERM", "SIGINT"])
  process.on(signal, () => child.kill(signal));
child.on("error", () => {
  emit("VERTEX_WEB_PREVIEW_START_FAILED");
  process.exitCode = 1;
});
child.on("exit", (code, signal) => {
  emit(
    `VERTEX_WEB_PREVIEW_EXIT code=${code ?? "none"} signal=${signal ?? "none"}`
  );
  process.exitCode = code ?? 1;
});
emit("VERTEX_WEB_PREVIEW_STARTING production-build loopback-only");
