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

// The rig units for the option-chain snapshot are copies of the installed files in
// ~/.config/systemd/user and ~/.local/bin. The wrapper runs against a fake uv in a temp home, so no
// test fetches a chain.
const read = (name: string): string =>
  readFileSync(fileURLToPath(new URL(`./${name}`, import.meta.url)), "utf8");
const values = (text: string, key: string): string[] =>
  text
    .split("\n")
    .filter((line) => line.startsWith(`${key}=`))
    .map((line) => line.slice(key.length + 1));

const WRAPPER = fileURLToPath(
  new URL("./vertex-option-chain-run", import.meta.url)
);
const DEFAULT_RUNNER = "Github/trading/vertex-research-public-ticks-runner";
const SNAPSHOT_ARGS =
  "run --no-project --python 3.12 --with yfinance==0.2.66 --exclude-newer 2026-11-11T00:00:00Z " +
  "python research/backtests/option-chain/snapshot.py --store";

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) {
    rmSync(root, { force: true, recursive: true });
  }
});

const runWrapper = (
  env: Record<string, string>,
  runner = "runner",
  exitCode = 0
): string => {
  const root = mkdtempSync(join(tmpdir(), "option-chain-units-"));
  roots.push(root);
  const shims = join(root, ".local/share/mise/shims");
  mkdirSync(shims, { recursive: true });
  mkdirSync(join(root, runner), { recursive: true });
  writeFileSync(
    join(shims, "uv"),
    '#!/usr/bin/env bash\necho "args:${*//"$HOME"/HOME} cwd:${PWD#"$HOME"/}"\nexit "${FAKE_UV_EXIT:-0}"\n'
  );
  chmodSync(join(shims, "uv"), 0o755);
  const result = spawnSync("bash", [WRAPPER], {
    encoding: "utf8",
    env: {
      FAKE_UV_EXIT: String(exitCode),
      HOME: root,
      ...(runner === DEFAULT_RUNNER
        ? {}
        : { OPTION_CHAIN_RUNNER_DIR: join(root, runner) }),
      ...env,
    },
  });
  // The unit state is the exit code of the snapshot: 1 marks a failed or incomplete run.
  expect(result.status).toBe(exitCode);
  return result.stdout.trim();
};

describe("vertex-option-chain units", () => {
  it("the timer runs at 10:20, 12:30 and 15:30 on weekdays in New York time", () => {
    const timer = read("vertex-option-chain.timer");
    expect(values(timer, "OnCalendar")).toEqual(
      ["10:20", "12:30", "15:30"].map(
        (time) => `Mon..Fri *-*-* ${time}:00 America/New_York`
      )
    );
    expect(values(timer, "Persistent")).toEqual(["true"]);
  });

  it("the service runs the wrapper, which owns the runner checkout path", () => {
    const service = read("vertex-option-chain.service");
    expect(values(service, "ExecStart")).toEqual([
      "%h/.local/bin/vertex-option-chain-run",
    ]);
    // A WorkingDirectory here would fail at chdir when only OPTION_CHAIN_RUNNER_DIR names the checkout.
    expect(values(service, "WorkingDirectory")).toEqual([]);
    expect(values(service, "Type")).toEqual(["oneshot"]);
  });

  it("the wrapper runs the snapshot with the pinned yfinance into the default store", () => {
    expect(runWrapper({})).toBe(
      `args:${SNAPSHOT_ARGS} HOME/.local/share/vertex/option-chain cwd:runner`
    );
  });

  it("the wrapper defaults to the public ticks runner checkout", () => {
    expect(runWrapper({}, DEFAULT_RUNNER)).toBe(
      `args:${SNAPSHOT_ARGS} HOME/.local/share/vertex/option-chain cwd:${DEFAULT_RUNNER}`
    );
  });

  it("the wrapper writes to OPTION_CHAIN_STORE when it is set", () => {
    expect(runWrapper({ OPTION_CHAIN_STORE: "/data/chains" })).toBe(
      `args:${SNAPSHOT_ARGS} /data/chains cwd:runner`
    );
  });

  it("the wrapper passes the exit code of the snapshot through", () => {
    expect(runWrapper({}, "runner", 1)).toBe(
      `args:${SNAPSHOT_ARGS} HOME/.local/share/vertex/option-chain cwd:runner`
    );
  });

  it("the wrapper exits 127 with a message when uv is not installed", () => {
    const root = mkdtempSync(join(tmpdir(), "option-chain-units-"));
    roots.push(root);
    mkdirSync(join(root, "runner"));
    const result = spawnSync("bash", [WRAPPER], {
      encoding: "utf8",
      env: { HOME: root, OPTION_CHAIN_RUNNER_DIR: join(root, "runner") },
    });
    expect(result.status).toBe(127);
    expect(result.stdout).toBe("");
    expect(result.stderr).toContain(
      `uv is not installed (${root}/.local/share/mise/shims/uv); run mise use -g uv`
    );
  });

  it("loads the operator write key from the key file when VERTEX_ORIGIN is set without printing it", () => {
    const root = mkdtempSync(join(tmpdir(), "option-chain-units-"));
    roots.push(root);
    const shims = join(root, ".local/share/mise/shims");
    const configDir = join(root, ".config/vertex");
    mkdirSync(shims, { recursive: true });
    mkdirSync(configDir, { recursive: true });
    mkdirSync(join(root, "runner"), { recursive: true });
    writeFileSync(
      join(configDir, "sector-rotation-key"),
      "dfk_test_secret_1\n"
    );
    writeFileSync(
      join(shims, "uv"),
      '#!/usr/bin/env bash\necho "has_key:${VERTEX_AGENT_API_KEY:+yes} args:${*//"$HOME"/HOME}"\n'
    );
    chmodSync(join(shims, "uv"), 0o755);

    const withOrigin = spawnSync("bash", [WRAPPER, "--backfill", "--dry-run"], {
      encoding: "utf8",
      env: {
        HOME: root,
        OPTION_CHAIN_RUNNER_DIR: join(root, "runner"),
        VERTEX_ORIGIN: "https://vertex.test",
      },
    });
    expect(withOrigin.status).toBe(0);
    expect(withOrigin.stdout.trim()).toBe(
      `has_key:yes args:${SNAPSHOT_ARGS} HOME/.local/share/vertex/option-chain --backfill --dry-run`
    );
    expect(withOrigin.stdout).not.toContain("dfk_test_secret_1");
    expect(withOrigin.stderr).not.toContain("dfk_test_secret_1");

    const disabled = spawnSync("bash", [WRAPPER], {
      encoding: "utf8",
      env: {
        HOME: root,
        OPTION_CHAIN_PUSH: "0",
        OPTION_CHAIN_RUNNER_DIR: join(root, "runner"),
        VERTEX_AGENT_API_KEY: "dfk_inherited_should_clear",
        VERTEX_ORIGIN: "https://vertex.test",
      },
    });
    expect(disabled.status).toBe(0);
    expect(disabled.stdout.trim()).toBe(
      `has_key: args:${SNAPSHOT_ARGS} HOME/.local/share/vertex/option-chain`
    );

    const missingKey = spawnSync("bash", [WRAPPER], {
      encoding: "utf8",
      env: {
        HOME: root,
        OPTION_CHAIN_KEY_FILE: join(root, "missing-key"),
        OPTION_CHAIN_PUSH: "1",
        OPTION_CHAIN_RUNNER_DIR: join(root, "runner"),
        VERTEX_ORIGIN: "https://vertex.test",
      },
    });
    expect(missingKey.status).toBe(0);
    expect(missingKey.stderr).toContain(
      "OPTION_CHAIN_PUSH=1 but VERTEX_ORIGIN/VERTEX_API_URL or the key file is missing"
    );
  });
  it("extended forms-etfs and leaders timers run on staggered weekday ET slots without overlapping core7", () => {
    const coreTimer = read("vertex-option-chain.timer");
    const etfsTimer = read("vertex-option-chain-forms-etfs.timer");
    const leadersTimer = read("vertex-option-chain-leaders.timer");

    const coreSlots = values(coreTimer, "OnCalendar");
    const etfsSlots = values(etfsTimer, "OnCalendar");
    const leadersSlots = values(leadersTimer, "OnCalendar");

    expect(etfsSlots).toEqual(
      ["12:00", "15:00"].map(
        (time) => `Mon..Fri *-*-* ${time}:00 America/New_York`
      )
    );
    expect(leadersSlots).toEqual(
      ["11:15", "14:00"].map(
        (time) => `Mon..Fri *-*-* ${time}:00 America/New_York`
      )
    );
    for (const timer of [etfsTimer, leadersTimer]) {
      expect(values(timer, "Persistent")).toEqual(["false"]);
      expect(values(timer, "AccuracySec")).toEqual(["30s"]);
      expect(values(timer, "WantedBy")).toEqual(["timers.target"]);
    }

    // Verify full [start, start + TimeoutStartSec) windows never overlap across the 3 option-chain timers.
    const parseEtSeconds = (slot: string): number => {
      const match = /\s(\d{2}):(\d{2}):(\d{2})\sAmerica\/New_York$/.exec(slot);
      expect(match).not.toBeNull();
      return (
        Number(match?.[1]) * 3600 + Number(match?.[2]) * 60 + Number(match?.[3])
      );
    };
    const unitWindows = (
      slots: string[],
      serviceName: string
    ): Array<{ end: number; name: string; start: number }> => {
      const timeout = Number(values(read(serviceName), "TimeoutStartSec")[0]);
      expect(timeout).toBeGreaterThan(0);
      return slots.map((slot) => {
        const start = parseEtSeconds(slot);
        return { end: start + timeout, name: serviceName, start };
      });
    };
    const windows = [
      ...unitWindows(coreSlots, "vertex-option-chain.service"),
      ...unitWindows(etfsSlots, "vertex-option-chain-forms-etfs.service"),
      ...unitWindows(leadersSlots, "vertex-option-chain-leaders.service"),
    ].sort((a, b) => a.start - b.start);
    for (let i = 1; i < windows.length; i += 1) {
      const prev = windows[i - 1];
      const curr = windows[i];
      expect(prev).toBeDefined();
      expect(curr).toBeDefined();
      if (prev && curr) {
        expect(curr.start).toBeGreaterThanOrEqual(prev.end);
      }
    }
  });

  it("extended services reuse the wrapper with universe presets, pacing, and timeouts", () => {
    const etfsService = read("vertex-option-chain-forms-etfs.service");
    expect(values(etfsService, "ExecStart")).toEqual([
      "%h/.local/bin/vertex-option-chain-run --symbols forms-etfs --symbol-delay 0.5 --min-measured-ratio 0.75",
    ]);
    expect(values(etfsService, "WorkingDirectory")).toEqual([]);
    expect(values(etfsService, "Type")).toEqual(["oneshot"]);
    expect(values(etfsService, "NoNewPrivileges")).toEqual(["yes"]);
    expect(values(etfsService, "EnvironmentFile")).toEqual([
      "-%h/.config/vertex/option-chain.env",
    ]);
    expect(values(etfsService, "TimeoutStartSec")).toEqual(["1700"]);

    const leadersService = read("vertex-option-chain-leaders.service");
    expect(values(leadersService, "ExecStart")).toEqual([
      "%h/.local/bin/vertex-option-chain-run --symbols leaders --ibkr-expiries 1 --symbol-delay 0.5 --min-measured-ratio 0.90",
    ]);
    expect(values(leadersService, "WorkingDirectory")).toEqual([]);
    expect(values(leadersService, "Type")).toEqual(["oneshot"]);
    expect(values(leadersService, "NoNewPrivileges")).toEqual(["yes"]);
    expect(values(leadersService, "EnvironmentFile")).toEqual([
      "-%h/.config/vertex/option-chain.env",
    ]);
    expect(values(leadersService, "TimeoutStartSec")).toEqual(["2700"]);
  });

  it("the wrapper forwards extended universe and pacing flags to snapshot.py", () => {
    const root = mkdtempSync(join(tmpdir(), "option-chain-units-"));
    roots.push(root);
    const shims = join(root, ".local/share/mise/shims");
    mkdirSync(shims, { recursive: true });
    mkdirSync(join(root, "runner"), { recursive: true });
    writeFileSync(
      join(shims, "uv"),
      '#!/usr/bin/env bash\necho "args:${*//"$HOME"/HOME}"\n'
    );
    chmodSync(join(shims, "uv"), 0o755);

    const etfs = spawnSync(
      "bash",
      [
        WRAPPER,
        "--symbols",
        "forms-etfs",
        "--symbol-delay",
        "0.5",
        "--min-measured-ratio",
        "0.75",
      ],
      {
        encoding: "utf8",
        env: { HOME: root, OPTION_CHAIN_RUNNER_DIR: join(root, "runner") },
      }
    );
    expect(etfs.status).toBe(0);
    expect(etfs.stdout.trim()).toBe(
      `args:${SNAPSHOT_ARGS} HOME/.local/share/vertex/option-chain --symbols forms-etfs --symbol-delay 0.5 --min-measured-ratio 0.75`
    );

    const leaders = spawnSync(
      "bash",
      [
        WRAPPER,
        "--symbols",
        "leaders",
        "--ibkr-expiries",
        "1",
        "--symbol-delay",
        "0.5",
        "--min-measured-ratio",
        "0.90",
      ],
      {
        encoding: "utf8",
        env: { HOME: root, OPTION_CHAIN_RUNNER_DIR: join(root, "runner") },
      }
    );
    expect(leaders.status).toBe(0);
    expect(leaders.stdout.trim()).toBe(
      `args:${SNAPSHOT_ARGS} HOME/.local/share/vertex/option-chain --symbols leaders --ibkr-expiries 1 --symbol-delay 0.5 --min-measured-ratio 0.90`
    );
  });
});
