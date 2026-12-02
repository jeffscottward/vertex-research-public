import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { parse } from "yaml";
import { z } from "zod";

// Invariants of the owned exec-node compose file (runtime/docker-compose.yml). The file is read
// as text and parsed here, so this runs in CI without Docker. The schemas are strict: a service
// key, a top-level key or a value form that is not listed below fails the parse, so a new compose
// feature (host namespaces, devices, extends, include, another volume form) needs a reviewed
// change of this file. Rules for every service:
//   1. an image that is not built from this tree is pinned to a sha256 digest;
//   2. memory (with equal swap limit), CPU, process and OOM-score limits are set;
//   3. volumes are short-form binds of a named directory below the runtime root;
//   4. a published port binds a loopback address by default.
// The opt-in second file (runtime/docker-compose.watchdog-docker.yml) adds only the Docker socket
// to the watchdog.
const runtime = fileURLToPath(new URL("./runtime/", import.meta.url));

// "${VERTEX_QUANT_HOST_ROOT:-.}/<dir>[/<dir>...]:<container path>[:ro]", no ".." segment.
const ROOT_BIND =
  /^\$\{VERTEX_QUANT_HOST_ROOT:-\.\}(?:\/(?!\.\.?(?:\/|:))[A-Za-z0-9._-]+)+:\/[A-Za-z0-9._/-]+(?::ro)?$/u;
const PINNED_IMAGE =
  /^[a-z0-9][a-z0-9._/-]*(?::[\w.-]+)?@sha256:[0-9a-f]{64}$/u;
const BUILT_IMAGE = /^ibkr-nautilus-exec-node-[a-z-]+:phase01$/u;
// "127.0.0.1:host:container" or "${NAME:-127.0.0.1}:host:container".
const LOOPBACK_PORT = /^(?:127\.0\.0\.1|\$\{[A-Z0-9_]+:-127\.0\.0\.1\}):/u;
const MEMORY = /^[1-9]\d*[mg]$/u;

const ServiceSchema = z.strictObject({
  build: z
    .strictObject({
      args: z.record(z.string(), z.string()).optional(),
      context: z.literal("."),
      dockerfile: z.string(),
    })
    .optional(),
  cap_drop: z.tuple([z.literal("ALL")]).optional(),
  command: z.array(z.string()).optional(),
  cpus: z.string().regex(/^\d\.\d$/u),
  depends_on: z
    .record(
      z.string(),
      z.strictObject({ condition: z.literal("service_healthy") })
    )
    .optional(),
  environment: z
    .record(z.string(), z.union([z.string(), z.number()]))
    .optional(),
  expose: z.array(z.string()).optional(),
  healthcheck: z.record(z.string(), z.unknown()).optional(),
  image: z.string(),
  labels: z.record(z.string(), z.string()).optional(),
  logging: z.record(z.string(), z.unknown()),
  mem_limit: z.string().regex(MEMORY),
  memswap_limit: z.string().regex(MEMORY),
  networks: z.tuple([z.literal("prototype")]),
  oom_score_adj: z.number().int().min(-1000).max(1000),
  pids_limit: z.number().int().min(64).max(4096),
  ports: z.array(z.string().regex(LOOPBACK_PORT)).optional(),
  profiles: z.array(z.string()).optional(),
  restart: z.enum(["always", "unless-stopped"]),
  security_opt: z.tuple([z.literal("no-new-privileges:true")]).optional(),
  volumes: z.array(z.string().regex(ROOT_BIND)).optional(),
});
const ComposeSchema = z.strictObject({
  name: z.literal("ibkr-nautilus-exec-node"),
  networks: z.strictObject({
    prototype: z.strictObject({ driver: z.literal("bridge") }),
  }),
  services: z.record(z.string(), ServiceSchema),
  "x-bounded-logging": z.record(z.string(), z.unknown()),
});

const base = ComposeSchema.parse(
  parse(readFileSync(`${runtime}docker-compose.yml`, "utf8"))
);
const services = Object.entries(base.services);

describe("exec-node compose file", () => {
  it("defines the expected services", () => {
    expect(Object.keys(base.services).sort()).toEqual([
      "ib-gateway",
      "nautilus-trader",
      "netdata",
      "postgres",
      "redis",
      "uptime-kuma",
      "watchdog",
    ]);
  });

  it.each(services)(
    "%s pins an external image to a digest",
    (_name, service) => {
      expect(service.image).toMatch(
        service.build === undefined ? PINNED_IMAGE : BUILT_IMAGE
      );
    }
  );

  it.each(services)(
    "%s sets equal memory and swap limits and a CPU share",
    (_name, service) => {
      expect(service.memswap_limit).toBe(service.mem_limit);
      expect(Number(service.cpus)).toBeGreaterThan(0);
      expect(Number(service.cpus)).toBeLessThanOrEqual(4);
    }
  );

  it("gives the trading containers a lower OOM score than the dashboards", () => {
    for (const trading of ["ib-gateway", "nautilus-trader"]) {
      for (const dashboard of ["netdata", "uptime-kuma"]) {
        expect(base.services[trading]?.oom_score_adj).toBeLessThan(
          base.services[dashboard]?.oom_score_adj ?? Number.NaN
        );
      }
    }
  });

  it("mounts exactly the expected directories", () => {
    expect(
      Object.fromEntries(
        services.map(([name, service]) => [name, service.volumes ?? []])
      )
    ).toEqual({
      "ib-gateway": [],
      "nautilus-trader": [
        "${VERTEX_QUANT_HOST_ROOT:-.}/data:/app/data",
        "${VERTEX_QUANT_HOST_ROOT:-.}/arm:/app/arm:ro",
        "${VERTEX_QUANT_HOST_ROOT:-.}/arm-state/node:/app/arm-state/node",
        "${VERTEX_QUANT_HOST_ROOT:-.}/arm-state/watchdog:/app/arm-state/watchdog:ro",
      ],
      netdata: [
        "${VERTEX_QUANT_HOST_ROOT:-.}/data/netdata/config:/etc/netdata",
        "${VERTEX_QUANT_HOST_ROOT:-.}/data/netdata/lib:/var/lib/netdata",
        "${VERTEX_QUANT_HOST_ROOT:-.}/data/netdata/cache:/var/cache/netdata",
      ],
      postgres: [
        "${VERTEX_QUANT_HOST_ROOT:-.}/data/postgres:/var/lib/postgresql/data",
      ],
      redis: ["${VERTEX_QUANT_HOST_ROOT:-.}/data/redis:/data"],
      "uptime-kuma": [
        "${VERTEX_QUANT_HOST_ROOT:-.}/data/uptime-kuma:/app/data",
      ],
      watchdog: [
        "${VERTEX_QUANT_HOST_ROOT:-.}/data:/app/data",
        "${VERTEX_QUANT_HOST_ROOT:-.}/watchdog:/app/watchdog:ro",
        "${VERTEX_QUANT_HOST_ROOT:-.}/arm-state/watchdog:/app/arm-state/watchdog",
      ],
    });
  });

  it("mounts the arm directory read-only into the node only", () => {
    const armBinds = services.flatMap(([name, service]) =>
      (service.volumes ?? [])
        .filter((volume) => /\/arm(?:-state)?(?:\/|:)/u.test(volume))
        .map((volume) => [name, volume] as const)
    );
    expect(armBinds).toEqual([
      ["nautilus-trader", "${VERTEX_QUANT_HOST_ROOT:-.}/arm:/app/arm:ro"],
      [
        "nautilus-trader",
        "${VERTEX_QUANT_HOST_ROOT:-.}/arm-state/node:/app/arm-state/node",
      ],
      [
        "nautilus-trader",
        "${VERTEX_QUANT_HOST_ROOT:-.}/arm-state/watchdog:/app/arm-state/watchdog:ro",
      ],
      [
        "watchdog",
        "${VERTEX_QUANT_HOST_ROOT:-.}/arm-state/watchdog:/app/arm-state/watchdog",
      ],
    ]);
    const node = base.services["nautilus-trader"]?.environment;
    expect(node?.["NAUTILUS_ARMED_PATH"]).toBe("/app/arm/ARMED");
    expect(node?.["NAUTILUS_ARM_PUBLIC_KEY_PATH"]).toBe(
      "/app/arm/arm-signing-public.pem"
    );
    expect(
      base.services["watchdog"]?.environment?.[
        "NAUTILUS_ARM_WATCHDOG_VOID_PATH"
      ]
    ).toBe("/app/arm-state/watchdog/VOID_BEFORE");
  });

  it.each(["nautilus-trader", "watchdog"])(
    "%s drops all capabilities and new privileges",
    (name) => {
      expect(base.services[name]?.cap_drop).toEqual(["ALL"]);
      expect(base.services[name]?.security_opt).toEqual([
        "no-new-privileges:true",
      ]);
    }
  );

  it("binds the watchdog health endpoint to loopback in its container", () => {
    const watchdog = base.services["watchdog"];
    expect(watchdog?.environment?.["WATCHDOG_HEALTH_HOST"]).toBe("127.0.0.1");
    expect(watchdog?.expose).toBeUndefined();
    expect(watchdog?.ports).toBeUndefined();
  });

  it.each([
    "/var/run/docker.sock:/var/run/docker.sock",
    "/var/run:/var/run",
    "/:/host",
    ".:/app",
    "${VERTEX_QUANT_HOST_ROOT:-.}:/app",
    "${VERTEX_QUANT_HOST_ROOT:-.}/.:/app",
    "${VERTEX_QUANT_HOST_ROOT:-.}/..:/app",
    "${VERTEX_QUANT_HOST_ROOT:-.}/data/../..:/app",
    "${VERTEX_QUANT_HOST_ROOT-.}/data:/app/data",
    "${OTHER_ROOT:-/}/data:/app/data",
    "named_volume:/data",
  ])("the volume rule refuses %s", (volume) => {
    expect(volume).not.toMatch(ROOT_BIND);
  });

  it.each([
    { network_mode: "host" },
    { privileged: true },
    { pid: "host" },
    { ipc: "host" },
    { userns_mode: "host" },
    { cap_add: ["SYS_ADMIN"] },
    { devices: ["/dev/kmsg"] },
    { volumes_from: ["watchdog"] },
    { extends: { service: "watchdog" } },
    { security_opt: ["seccomp:unconfined"] },
    { mem_limit: "0m", memswap_limit: "0m" },
    { ports: ["8081:8081"] },
    { ports: ["0.0.0.0:8081:8081"] },
    {
      volumes: [{ source: "/var/run/docker.sock", target: "/x", type: "bind" }],
    },
  ])("the service schema refuses %j", (extra) => {
    expect(
      ServiceSchema.safeParse({ ...base.services["redis"], ...extra }).success
    ).toBe(false);
  });

  it("the compose schema refuses an include and a named volume", () => {
    for (const extra of [
      { include: ["other.yml"] },
      { volumes: { data: {} } },
    ]) {
      expect(ComposeSchema.safeParse({ ...base, ...extra }).success).toBe(
        false
      );
    }
  });

  it("the opt-in file adds only the Docker socket to the watchdog", () => {
    const optIn = z
      .strictObject({
        services: z.strictObject({
          watchdog: z.strictObject({
            labels: z.record(z.string(), z.string()),
            volumes: z.array(z.record(z.string(), z.unknown())),
          }),
        }),
      })
      .parse(
        parse(
          readFileSync(`${runtime}docker-compose.watchdog-docker.yml`, "utf8")
        )
      );
    expect(optIn.services.watchdog.volumes).toEqual([
      {
        read_only: false,
        source: "/var/run/docker.sock",
        target: "/var/run/docker.sock",
        type: "bind",
      },
    ]);
  });
});
