import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const unit = readFileSync(
  new URL("./vertex-web.service", import.meta.url),
  "utf8"
);

const directives = (key: string): string[] =>
  unit
    .split("\n")
    .filter((line) => line.startsWith(`${key}=`))
    .map((line) => line.slice(key.length + 1));

describe("vertex-web.service", () => {
  it("runs the runner as the dedicated service user from /opt, with no path under /home", () => {
    expect(directives("User")).toEqual(["vertex-web"]);
    expect(directives("Group")).toEqual(["vertex-web"]);
    expect(directives("WorkingDirectory")).toEqual([
      "/opt/vertex-web/app/private/basic-app-named",
    ]);
    expect(directives("ExecStart")).toEqual([
      "/opt/vertex-web/bin/node /opt/vertex-web/app/infra/quantvps/run-preview.mjs",
    ]);
    expect(unit).not.toMatch(/\/home\/|\/root\/|mise\/installs/u);
  });

  it("needs no Docker access: the runner waits for PostgreSQL itself", () => {
    expect(directives("Requires")).toEqual([]);
    expect(directives("Wants")).toEqual(["docker.service"]);
    expect(directives("After")).toEqual([
      "docker.service network-online.target",
    ]);
    expect(unit).not.toMatch(/docker exec|pg_isready/u);
    // Longer than the runner's 120 s database wait.
    expect(directives("TimeoutStartSec")).toEqual(["150"]);
  });

  it("creates the bindings copy as root and nothing else", () => {
    expect(directives("ExecStartPre")).toEqual([
      "+/usr/bin/install -o vertex-web -g vertex-web -m 0600 /dev/null /opt/vertex-web/app/apps/web/dist/server/.dev.vars",
    ]);
  });

  it("applies the sandbox directives", () => {
    for (const [key, value] of [
      ["NoNewPrivileges", "yes"],
      ["ProtectSystem", "strict"],
      ["ProtectHome", "yes"],
      ["PrivateTmp", "yes"],
      ["PrivateDevices", "yes"],
      ["ProtectKernelTunables", "yes"],
      ["ProtectKernelModules", "yes"],
      ["ProtectKernelLogs", "yes"],
      ["ProtectControlGroups", "yes"],
      ["ProtectClock", "yes"],
      ["ProtectHostname", "yes"],
      ["ProtectProc", "invisible"],
      ["RestrictNamespaces", "yes"],
      ["RestrictRealtime", "yes"],
      ["RestrictSUIDSGID", "yes"],
      ["LockPersonality", "yes"],
      ["RemoveIPC", "yes"],
      ["CapabilityBoundingSet", ""],
      ["AmbientCapabilities", ""],
      [
        "SystemCallFilter",
        "@system-service pkey_alloc pkey_free pkey_mprotect",
      ],
      ["SystemCallErrorNumber", "EPERM"],
      ["SystemCallArchitectures", "native"],
      ["DevicePolicy", "closed"],
      ["UMask", "0077"],
    ] as const) {
      expect(directives(key), key).toEqual([value]);
    }
    expect(directives("RestrictAddressFamilies")).toEqual([
      "AF_INET AF_INET6 AF_UNIX AF_NETLINK",
    ]);
    // The JavaScript engines need writable executable memory.
    expect(directives("MemoryDenyWriteExecute")).toEqual([]);
  });

  it("writes only to its state, the bindings copy and the Worker cache state", () => {
    expect(directives("ReadWritePaths")).toEqual([
      "/opt/vertex-web/app/private/basic-app-named",
      "/opt/vertex-web/app/apps/web/dist/server",
      "/opt/vertex-web/app/apps/web/.wrangler/state",
    ]);
  });
});
