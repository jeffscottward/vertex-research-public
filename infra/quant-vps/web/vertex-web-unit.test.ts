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
  it("runs the persistent Node server as vertex-web from the atomic current symlink, with no /home path", () => {
    expect(directives("User")).toEqual(["vertex-web"]);
    expect(directives("Group")).toEqual(["vertex-web"]);
    expect(directives("WorkingDirectory")).toEqual([
      "/opt/vertex-web/shared/private/basic-app-named",
    ]);
    expect(directives("ExecStart")).toEqual([
      "/opt/vertex-web/bin/node /opt/vertex-web/current/infra/quant-vps/web/run-server.mjs",
    ]);
    expect(unit).not.toMatch(/\/home\/|\/root\/|mise\/installs/u);
  });

  it("needs no Docker access and bounds startup and graceful stop timeouts", () => {
    expect(directives("Requires")).toEqual([]);
    expect(directives("Wants")).toEqual(["docker.service"]);
    expect(directives("After")).toEqual(["docker.service"]);
    expect(unit).not.toMatch(/docker exec|pg_isready/u);
    expect(directives("TimeoutStartSec")).toEqual(["150"]);
    expect(directives("TimeoutStopSec")).toEqual(["20"]);
  });

  it("requires no root ExecStartPre helper and writes no .dev.vars copy", () => {
    expect(directives("ExecStartPre")).toEqual([]);
    expect(unit).not.toContain(".dev.vars");
    expect(unit).not.toContain(".wrangler");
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
    // V8 needs writable executable memory.
    expect(directives("MemoryDenyWriteExecute")).toEqual([]);
  });

  it("writes ONLY to shared private state (releases stay 100% read-only)", () => {
    expect(directives("ReadWritePaths")).toEqual([
      "/opt/vertex-web/shared/private/basic-app-named",
    ]);
  });
});
