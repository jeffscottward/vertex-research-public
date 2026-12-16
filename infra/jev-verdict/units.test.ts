import { spawnSync } from "node:child_process";
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";

const read = (name: string): string =>
  readFileSync(fileURLToPath(new URL(`./${name}`, import.meta.url)), "utf8");
const values = (text: string, key: string): string[] =>
  text
    .split("\n")
    .filter((line) => line.startsWith(`${key}=`))
    .map((line) => line.slice(key.length + 1));

const WRAPPER = fileURLToPath(
  new URL("./vertex-jev-refresh-run", import.meta.url)
);
const KEY = "secret-jev-write-key";

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) {
    rmSync(root, { force: true, recursive: true });
  }
});

const setupHome = (
  options: Readonly<{ bun?: boolean; keyMode?: number | null }> = {}
): string => {
  const root = mkdtempSync(join(tmpdir(), "jev-units-"));
  roots.push(root);
  const runner = join(root, "runner");
  mkdirSync(runner, { recursive: true });
  writeFileSync(join(runner, ".bun-version"), "9.8.7\n");
  if (options.bun !== false) {
    const bin = join(root, ".local/share/mise/installs/bun/9.8.7/bin");
    mkdirSync(bin, { recursive: true });
    writeFileSync(
      join(bin, "bun"),
      '#!/usr/bin/env bash\necho "args:$* key:$VERTEX_AGENT_API_KEY origin:$VERTEX_ORIGIN"\n'
    );
    chmodSync(join(bin, "bun"), 0o755);
  }
  if (options.keyMode !== null) {
    mkdirSync(join(root, ".config/vertex"), { recursive: true });
    const keyPath = join(root, ".config/vertex/sector-rotation-key");
    writeFileSync(keyPath, `${KEY}\r\n`);
    chmodSync(keyPath, options.keyMode ?? 0o600);
  }
  return root;
};

const runWrapper = (
  root: string,
  env: Record<string, string> = {},
  args: readonly string[] = []
) =>
  spawnSync("bash", [WRAPPER, ...args], {
    encoding: "utf8",
    env: {
      GOLIVE_RUNNER_DIR: join(root, "runner"),
      HOME: root,
      VERTEX_ORIGIN: "https://vertex.example",
      ...env,
    },
  });

describe("vertex-jev-refresh units", () => {
  it("schedules 10 explicit 45-minute weekday slots in New York time with Persistent=false", () => {
    const timer = read("vertex-jev-refresh.timer");
    expect(values(timer, "OnCalendar")).toEqual([
      "Mon..Fri *-*-* 08:45:00 America/New_York",
      "Mon..Fri *-*-* 09:30:00 America/New_York",
      "Mon..Fri *-*-* 10:15:00 America/New_York",
      "Mon..Fri *-*-* 11:00:00 America/New_York",
      "Mon..Fri *-*-* 11:45:00 America/New_York",
      "Mon..Fri *-*-* 12:30:00 America/New_York",
      "Mon..Fri *-*-* 13:15:00 America/New_York",
      "Mon..Fri *-*-* 14:00:00 America/New_York",
      "Mon..Fri *-*-* 14:45:00 America/New_York",
      "Mon..Fri *-*-* 15:30:00 America/New_York",
    ]);
    expect(values(timer, "Persistent")).toEqual(["false"]);
  });

  it("configures the oneshot service with NoNewPrivileges and golive-drafts.env", () => {
    const service = read("vertex-jev-refresh.service");
    expect(values(service, "Type")).toEqual(["oneshot"]);
    expect(values(service, "EnvironmentFile")).toEqual([
      "-%h/.config/vertex/golive-drafts.env",
    ]);
    expect(values(service, "ExecStart")).toEqual([
      "%h/.local/bin/vertex-jev-refresh-run",
    ]);
    expect(values(service, "NoNewPrivileges")).toEqual(["yes"]);
  });

  it("runs vertex:jev:tick with the 0600 write key and refuses missing bun, origin or unsafe key permissions", () => {
    const okRoot = setupHome();
    const ok = runWrapper(okRoot, {}, ["--dry-run"]);
    expect(ok.status).toBe(0);
    expect(ok.stdout.trim()).toBe(
      `args:run vertex:jev:tick --dry-run key:${KEY} origin:https://vertex.example`
    );

    const noBun = runWrapper(setupHome({ bun: false }));
    expect(noBun.status).toBe(127);

    const noOrigin = runWrapper(setupHome(), { VERTEX_ORIGIN: "" });
    expect(noOrigin.status).toBe(64);

    const badMode = runWrapper(setupHome({ keyMode: 0o644 }));
    expect(badMode.status).toBe(64);
  });
});
