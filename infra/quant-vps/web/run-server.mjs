// QuantVPS persistent Node.js production server for vertex-web (audit P0-1).
// Replaces the 3-process `run-preview.mjs` -> `vite preview` -> `workerd` chain with a single
// persistent Node.js HTTP server (`vinext/server/prod-server`) backed by a shared `pg.Pool`.
//
// Route: browser -> vertex-web-tailnet Caddy (https://<VERTEX_TAILNET_HOST>:3451,
// keeps Host, sets X-Forwarded-Proto: https, strips X-Forwarded-Host, rejects foreign Origin)
// -> 127.0.0.1:3450.
//
// Unit: infra/quant-vps/web/vertex-web.service runs this as the non-login user vertex-web
// from /opt/vertex-web/current/infra/quant-vps/web/run-server.mjs with
// WorkingDirectory=/opt/vertex-web/shared/private/basic-app-named.
//
// Bindings: <stateDir>/.prod.vars (owner-only, 0600). Validated and loaded into memory only;
// no `.dev.vars` copy is ever written to disk. Host environment variables are never forwarded.
//
// Database: before accepting HTTP traffic, waits up to 120 s for PostgreSQL to answer
// ROLE_QUERY and refuses startup unless current_user and session_user are both `vertex_web`
// with no superuser, ownership, DDL, bypassrls, replication, or role-membership privileges.
//
// Logs: globally scrubbed stdout/stderr only (journald). No log file is written.
import { Buffer } from "node:buffer";
import {
  closeSync,
  constants,
  existsSync,
  fstatSync,
  mkdirSync,
  openSync,
  readFileSync,
} from "node:fs";
import { createRequire, registerHooks } from "node:module";
import { dirname, join, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parseEnv } from "node:util";

process.umask(0o077);

const releaseRoot = resolve(
  dirname(fileURLToPath(import.meta.url)),
  "../../.."
);
const webDir = join(releaseRoot, "apps/web");
const distDir = join(webDir, "dist");
const WEB_ROLE = "vertex_web";
const DATABASE_ENDPOINT = "127.0.0.1:5433";
const MAX_POOL_CONNECTIONS = 16;
const DEFAULT_POOL_CONNECTIONS = 12;
const SHUTDOWN_STEP_TIMEOUT_MS = 5000;

// Capture runner-only inputs before sanitizing process.env.
const rawStateDir = process.env.VERTEX_WEB_STATE_DIR;
const stateDir = rawStateDir ? resolve(rawStateDir) : process.cwd();
const rawDatabaseWaitMs = process.env.VERTEX_WEB_DATABASE_WAIT_MS ?? "120000";
const rawPort = process.env.VERTEX_WEB_PORT ?? "3450";
const listenPort = Number(rawPort);
if (!/^\d+$/u.test(rawPort) || listenPort < 0 || listenPort > 65_535) {
  throw new Error("VERTEX_WEB_PORT must be an integer between 0 and 65535.");
}

const privateRead = (filePath) => {
  // biome-ignore lint/suspicious/noBitwiseOperators: POSIX open flags are combined as a bit mask.
  const fd = openSync(filePath, constants.O_RDONLY | constants.O_NOFOLLOW);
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

const bindingsText = privateRead(join(stateDir, ".prod.vars"));
const bindings = parseEnv(bindingsText);

// The real tailnet origin is server-side config (APP_URL in .prod.vars), never committed:
// an https origin on port 3451 with no path.
const origin = bindings.APP_URL ?? "";
if (!/^https:\/\/[a-z0-9.-]+:3451$/u.test(origin)) {
  throw new Error(
    "QuantVPS APP_URL must be the https tailnet origin on port 3451."
  );
}
const originUrl = new URL(origin);

const REQUIRED_KEYS = [
  "DATABASE_URL",
  "BETTER_AUTH_SECRET",
  "CONTACT_THROTTLE_SECRET",
];
const RUNNER_OWNED_KEYS = [
  "VERTEX_SELF_HOSTED_ORIGIN",
  "NODE_ENV",
  "VERTEX_WEB_DB_POOL",
  "VINEXT_TRUST_PROXY",
  "VINEXT_TRUSTED_HOSTS",
];
const emailDisabled =
  bindings.EMAIL_PROVIDER === "disabled" &&
  bindings.EMAIL_TRANSPORT === "disabled";
const emailResend =
  bindings.EMAIL_PROVIDER === "resend" &&
  bindings.EMAIL_TRANSPORT === "resend" &&
  /^re_[A-Za-z0-9_]{20,}$/u.test(bindings.RESEND_API_KEY ?? "") &&
  Boolean(bindings.EMAIL_FROM);
const production = bindings.APP_ENV === "production";

if (
  REQUIRED_KEYS.some((key) => !bindings[key]) ||
  RUNNER_OWNED_KEYS.some((key) => key in bindings) ||
  !(bindings.APP_ENV === "development" || production) ||
  bindings.APP_URL !== origin ||
  bindings.BETTER_AUTH_URL !== origin ||
  bindings.DATABASE_PROVIDER !== "postgres" ||
  (production &&
    (bindings.DATABASE_SELF_HOSTED_ENDPOINT !== DATABASE_ENDPOINT ||
      !bindings.DATABASE_PRIVILEGED_ROLES)) ||
  bindings.DEV_EMAIL_PREVIEW_ENDPOINT ||
  bindings.DEV_EMAIL_PREVIEW_KEY ||
  bindings.E2E_FIXTURES ||
  (bindings.VERTEX_UI_LAB ?? "off") !== "off" ||
  !(emailDisabled || emailResend)
) {
  throw new Error("QuantVPS production bindings are incomplete or unsafe.");
}

const rawPoolMax =
  bindings.VERTEX_WEB_DB_POOL_MAX ?? String(DEFAULT_POOL_CONNECTIONS);
const poolMax = Number(rawPoolMax);
if (
  !(/^[1-9]\d*$/u.test(rawPoolMax) && Number.isInteger(poolMax)) ||
  poolMax < 1 ||
  poolMax > MAX_POOL_CONNECTIONS
) {
  throw new Error(
    `VERTEX_WEB_DB_POOL_MAX must be an integer between 1 and ${MAX_POOL_CONNECTIONS}.`
  );
}

let databaseUrl;
try {
  databaseUrl = new URL(bindings.DATABASE_URL);
} catch {
  // The URL holds the password; never let the parse error print it.
  throw new Error("Unexpected local database binding.");
}
if (
  !(
    databaseUrl.protocol === "postgres:" ||
    databaseUrl.protocol === "postgresql:"
  ) ||
  `${databaseUrl.hostname}:${databaseUrl.port}` !== DATABASE_ENDPOINT ||
  databaseUrl.pathname !== "/vertex_research_development" ||
  databaseUrl.username !== WEB_ROLE ||
  databaseUrl.search !== ""
) {
  throw new Error("Unexpected local database binding.");
}

// Derive secrets dynamically from every secret-like key and every *_DATABASE_URL password.
const collectedSecrets = new Set();
const addSecret = (value) => {
  if (typeof value === "string" && value.length >= 8) {
    collectedSecrets.add(value);
  }
};
for (const [key, value] of Object.entries(bindings)) {
  if (typeof value !== "string" || value.length === 0) continue;
  if (/(?:SECRET|TOKEN|KEY|PASSWORD|DATABASE_URL)/iu.test(key)) {
    addSecret(value);
  }
  if (/DATABASE_URL$/iu.test(key)) {
    try {
      const parsed = new URL(value);
      addSecret(parsed.password);
      try {
        addSecret(decodeURIComponent(parsed.password));
      } catch {
        // Malformed percent encoding in password; raw value is already registered.
      }
    } catch {
      // Unparseable auxiliary URL; full value is already registered above.
    }
  }
}
const secretValues = [...collectedSecrets].sort((a, b) => b.length - a.length);

const scrub = (line) => {
  let text = line.replace(/\u001b\[[0-9;]*[A-Za-z]/gu, "");
  for (const secret of secretValues) {
    text = text.split(secret).join("[redacted]");
  }
  text = text.replace(
    /(?:postgres(?:ql)?|https?):\/\/[^\s/@]+:[^\s/@]+@[^\s]*/giu,
    "[credential-bearing URL redacted]"
  );
  if (/(?:authorization|set-cookie|cookie)\s*[:=]/iu.test(text)) {
    return "[credential-bearing header redacted]";
  }
  if (/-----BEGIN|-----END|PRIVATE KEY/iu.test(text)) {
    return "[certificate or key material redacted]";
  }
  return text.slice(0, 16_384);
};

// Intercept ALL in-process stdout/stderr writes (vinext, evlog, pg, console.*) before any
// module loads so no secret, header, or PEM block can reach journald unscrubbed.
const rawStdoutWrite = process.stdout.write.bind(process.stdout);
const rawStderrWrite = process.stderr.write.bind(process.stderr);

const installScrubbedStream = (stream, rawWrite) => {
  let buffered = "";
  let privateBlock = false;
  const emitLine = (line) => {
    if (line.includes("-----BEGIN")) privateBlock = true;
    if (privateBlock) {
      if (line.includes("-----END")) privateBlock = false;
      return;
    }
    rawWrite(`${scrub(line)}\n`);
  };
  stream.write = (chunk, encoding, callback) => {
    const cb = typeof encoding === "function" ? encoding : callback;
    const text =
      typeof chunk === "string"
        ? chunk
        : Buffer.isBuffer(chunk) || chunk instanceof Uint8Array
          ? Buffer.from(chunk).toString(
              typeof encoding === "string" ? encoding : "utf8"
            )
          : String(chunk);
    buffered += text;
    let end = buffered.indexOf("\n");
    while (end >= 0) {
      const line = buffered.slice(0, end).replace(/\r$/u, "");
      buffered = buffered.slice(end + 1);
      emitLine(line);
      end = buffered.indexOf("\n");
    }
    if (buffered.length > 32_768) {
      buffered = "";
      rawWrite("[oversize process-output line withheld]\n");
    }
    if (typeof cb === "function") cb();
    return true;
  };
  return () => {
    if (buffered.length > 0 && !privateBlock) {
      rawWrite(`${scrub(buffered)}\n`);
    }
    buffered = "";
  };
};

const flushStdout = installScrubbedStream(process.stdout, rawStdoutWrite);
const flushStderr = installScrubbedStream(process.stderr, rawStderrWrite);

const emit = (text) => {
  rawStdoutWrite(`${scrub(String(text))}\n`);
};

process.on("unhandledRejection", (reason) => {
  const detail = reason instanceof Error ? reason.message : String(reason);
  emit(`VERTEX_WEB_UNHANDLED_REJECTION ${detail}`);
});

for (const requiredArtifact of ["dist/server/index.js", "dist/client"]) {
  if (!existsSync(join(webDir, requiredArtifact))) {
    emit(`VERTEX_WEB_SERVER_BUILD_MISSING ${requiredArtifact}`);
    throw new Error("The production build output is missing.");
  }
}

// Keep one read-only FD open on RELEASE_SHA (when present) so /proc/<pid>/fd/* reliably
// resolves to the live release directory for prune-releases.sh.
let releasePinFd;
const releaseShaPath = join(releaseRoot, "RELEASE_SHA");
if (existsSync(releaseShaPath)) {
  try {
    // biome-ignore lint/suspicious/noBitwiseOperators: POSIX open flags are combined as a bit mask.
    releasePinFd = openSync(
      releaseShaPath,
      constants.O_RDONLY | constants.O_NOFOLLOW
    );
  } catch {
    releasePinFd = undefined;
  }
}

// Sanitize process.env BEFORE checkDatabaseRole() so inherited PG* or host vars never apply.
const safeDirs = {
  HOME: join(stateDir, "home"),
  TMPDIR: join(stateDir, "tmp"),
  XDG_CACHE_HOME: join(stateDir, "cache"),
  XDG_CONFIG_HOME: join(stateDir, "config"),
};
for (const dir of Object.values(safeDirs)) {
  try {
    mkdirSync(dir, { mode: 0o700, recursive: true });
  } catch {
    // Directory may already exist or stateDir may be read-only in tests.
  }
}

for (const key of Object.keys(process.env)) {
  delete process.env[key];
}
Object.assign(process.env, {
  ...safeDirs,
  LANG: "C.UTF-8",
  NO_COLOR: "1",
  PATH: `${dirname(process.execPath)}:/usr/bin:/bin`,
  TZ: "UTC",
  ...bindings,
  NODE_ENV: "production",
  VERTEX_SELF_HOSTED_ORIGIN: origin,
  VERTEX_WEB_DB_POOL: "1",
  VERTEX_WEB_DB_POOL_MAX: String(poolMax),
  VINEXT_TRUST_PROXY: "1",
  VINEXT_TRUSTED_HOSTS: originUrl.host,
});

// Preserved least-privilege DB startup guard (audit P0-1): every true flag except
// `matches` and `session_matches` is a reason to refuse startup.
const ROLE_QUERY = `select current_user = $1 as matches,
  session_user = $1 as session_matches,
  r.rolsuper as superuser, r.rolcreaterole as create_role, r.rolcreatedb as create_database,
  r.rolreplication as replication, r.rolbypassrls as bypass_row_security,
  exists (select 1 from pg_database d where d.datname = current_database() and d.datdba = r.oid) as owns_database,
  exists (select 1 from pg_namespace n where n.nspowner = r.oid) as owns_schema,
  exists (select 1 from pg_class c where c.relowner = r.oid) as owns_relation,
  exists (select 1 from pg_proc p where p.proowner = r.oid) as owns_function,
  exists (select 1 from pg_auth_members m where m.member = r.oid) as role_member
from pg_roles r where r.rolname = current_user`;

const resolvePg = () => {
  const candidates = [
    join(releaseRoot, "node_modules/pg/package.json"),
    join(releaseRoot, "packages/db/package.json"),
  ];
  for (const candidate of candidates) {
    if (existsSync(candidate)) {
      return createRequire(candidate)("pg");
    }
  }
  throw new Error("Could not resolve pg driver from release node_modules.");
};

const checkDatabaseRole = async () => {
  const { Client } = resolvePg();
  const parsedWaitMs = Number(rawDatabaseWaitMs);
  const waitMs = Number.isFinite(parsedWaitMs)
    ? Math.min(Math.max(parsedWaitMs, 1000), 120_000)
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
              name === "matches" || name === "session_matches"
                ? value !== true
                : value !== false
            )
            .map(([name]) => (name === "matches" ? "not_web_role" : name));
    if (reasons.length > 0) {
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

// Same-thread cloudflare:workers runtime shim via Node 24 registerHooks().
// Secrets never enter a module URL or source string; the one-time Symbol is deleted on load.
const pendingWaitUntil = new Set();
const frozenRuntimeBindings = Object.freeze({
  ...bindings,
  VERTEX_SELF_HOSTED_ORIGIN: origin,
});
const waitUntil = (promise) => {
  const tracked = Promise.resolve(promise)
    .catch((error) => {
      const detail = error instanceof Error ? error.message : String(error);
      emit(`VERTEX_WEB_WAIT_UNTIL_ERROR ${detail}`);
    })
    .finally(() => {
      pendingWaitUntil.delete(tracked);
    });
  pendingWaitUntil.add(tracked);
};

const SHIM_SYMBOL = Symbol.for("vertex.quantvps.cloudflare-workers-shim");
const SHIM_URL = "node-shim:cloudflare-workers";
globalThis[SHIM_SYMBOL] = Object.freeze({
  env: frozenRuntimeBindings,
  tracing: undefined,
  waitUntil,
});

registerHooks({
  load(url, context, nextLoad) {
    if (url === SHIM_URL) {
      return {
        format: "module",
        shortCircuit: true,
        source: `
          const key = Symbol.for("vertex.quantvps.cloudflare-workers-shim");
          const shim = globalThis[key];
          delete globalThis[key];
          export const env = shim.env;
          export const waitUntil = shim.waitUntil;
          export const tracing = shim.tracing;
        `,
      };
    }
    return nextLoad(url, context);
  },
  resolve(specifier, context, nextResolve) {
    if (specifier === "cloudflare:workers") {
      return { shortCircuit: true, url: SHIM_URL };
    }
    return nextResolve(specifier, context);
  },
});

const resolveProdServerUrl = () => {
  const candidates = [
    join(releaseRoot, "node_modules/vinext/dist/server/prod-server.js"),
    join(webDir, "node_modules/vinext/dist/server/prod-server.js"),
  ];
  for (const candidate of candidates) {
    if (existsSync(candidate)) {
      return pathToFileURL(candidate).href;
    }
  }
  throw new Error(
    "Could not resolve vinext/dist/server/prod-server.js from release."
  );
};

// Dynamic import strictly AFTER process.env (VINEXT_TRUST_PROXY=1) and registerHooks are set.
const prodServer = await import(resolveProdServerUrl());
if (prodServer.trustProxy !== true) {
  throw new Error("VINEXT_TRUST_PROXY did not activate in vinext prod-server.");
}

const { server, port: actualPort } = await prodServer.startProdServer({
  host: "127.0.0.1",
  outDir: distDir,
  port: listenPort,
  silent: true,
});

const allowedHosts = new Set([
  originUrl.host.toLowerCase(),
  `127.0.0.1:${actualPort}`,
  `localhost:${actualPort}`,
  "127.0.0.1",
  "localhost",
]);

const normalizePathname = (rawUrl) => {
  const rawPath = (rawUrl ?? "/").split("?", 1)[0] ?? "/";
  const decoded = decodeURIComponent(rawPath);
  const collapsed = decoded.replaceAll("\\", "/").replace(/\/{2,}/gu, "/");
  const rooted = collapsed.startsWith("/") ? collapsed : `/${collapsed}`;
  return new URL(rooted, "http://localhost").pathname;
};

const safeLogPath = (rawUrl) => {
  const rawPath = (rawUrl ?? "/").split("?", 1)[0] ?? "/";
  return rawPath.replace(/[\r\n\u0000-\u001f]/gu, "").slice(0, 512) || "/";
};

// Replace vinext's request listener atomically so rejected hosts / /__debug never reach SSR/DB.
const vinextListeners = server.listeners("request");
server.removeAllListeners("request");
server.on("request", (req, res) => {
  const startedAt = Date.now();
  const method = (req.method ?? "GET").replace(/[\r\n\s]/gu, "").slice(0, 16);
  const logPath = safeLogPath(req.url);
  let logged = false;
  res.on("finish", () => {
    if (logged) return;
    logged = true;
    emit(
      `${method} ${logPath} ${res.statusCode} (${Date.now() - startedAt}ms)`
    );
  });
  res.on("close", () => {
    if (logged || res.writableFinished) return;
    logged = true;
    emit(`${method} ${logPath} ABORTED (${Date.now() - startedAt}ms)`);
  });

  const rawHost = req.headers.host;
  if (
    typeof rawHost !== "string" ||
    rawHost.length === 0 ||
    /[\s,]/u.test(rawHost) ||
    !allowedHosts.has(rawHost.toLowerCase())
  ) {
    res.writeHead(403, { "content-type": "text/plain; charset=utf-8" });
    res.end("Forbidden");
    return;
  }

  let pathname;
  try {
    pathname = normalizePathname(req.url);
  } catch {
    res.writeHead(400, { "content-type": "text/plain; charset=utf-8" });
    res.end("Bad Request");
    return;
  }
  if (/^\/__debug(?:\/|$)/iu.test(pathname)) {
    res.writeHead(404, { "content-type": "text/plain; charset=utf-8" });
    res.end("Not Found");
    return;
  }

  for (const listener of vinextListeners) {
    listener.call(server, req, res);
  }
});

let shuttingDown = false;
const bounded = (promise, ms) =>
  Promise.race([promise.catch(() => undefined), sleep(ms)]);

const shutdown = async (signal) => {
  if (shuttingDown) return;
  shuttingDown = true;
  emit(`VERTEX_WEB_SERVER_STOPPING signal=${signal}`);

  const closeHttp = new Promise((resolveClose) => {
    server.close(() => resolveClose());
  });
  server.closeIdleConnections?.();
  await bounded(closeHttp, SHUTDOWN_STEP_TIMEOUT_MS);
  server.closeAllConnections?.();

  if (pendingWaitUntil.size > 0) {
    await bounded(
      Promise.allSettled([...pendingWaitUntil]),
      SHUTDOWN_STEP_TIMEOUT_MS
    );
  }
  if (typeof globalThis.__VERTEX_CLOSE_DB_POOLS__ === "function") {
    await bounded(
      globalThis.__VERTEX_CLOSE_DB_POOLS__(),
      SHUTDOWN_STEP_TIMEOUT_MS
    );
  }
  if (releasePinFd !== undefined) {
    try {
      closeSync(releasePinFd);
    } catch {
      // Already closed.
    }
  }
  emit("VERTEX_WEB_SERVER_STOPPED");
  flushStdout();
  flushStderr();
  process.exit(0);
};

for (const signal of ["SIGTERM", "SIGINT"]) {
  process.on(signal, () => {
    void shutdown(signal);
  });
}

emit(
  `VERTEX_WEB_SERVER_READY host=127.0.0.1 port=${actualPort} db_pool=pg.Pool pool_max=${poolMax}`
);
