import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

// The exec-node broker-safety tests are standard-library Python unittest files:
// the signed arm record with its 7-day lifetime, void marks and close-only state
// (test_arm_record.py; needs the openssl binary and exits with an error without
// it, never with a skip), the watchdog void mark under the kill switch
// (test_arm_killswitch.py), the
// options-only, defined-risk order policy with its 2% max-loss cap and
// persisted close reservations (test_order_policy.py), policy v3 for
// defined-risk vertical spreads behind its switch (test_order_policy_v3.py), the run_live.py
// signal-intake removal (test_no_signal_intake.py), the disabled
// direct-placeOrder host script (test_transmit_disabled.py), plus the
// file-only checks of test_exec_node.py that pin those owned files against the
// frozen manifest and read host values from a host config file
// (HostConfigTests), the arm state paths, the node and watchdog void mark
// directories (10001:10001 0755) and verify checks (ArmStateTests,
// VerifyLogicTests), run_live.py's arm observation (RunLiveArmTests), the rig
// arm script with stub ssh and omp-approve (RigScriptTests), and the health reader that refuses redirects so a bearer
// token never reaches another location (HttpJsonRedirectTest, loopback server
// only). This test runs them so CI and pre-push cover them. They use
// temporary directories and fake clients only; nothing reaches a broker,
// Docker or QuantVPS.
const here = fileURLToPath(new URL(".", import.meta.url));
const SUITES: ReadonlyArray<{ name: string; args: readonly string[] }> = [
  { args: [], name: "test_arm_record.py" },
  { args: [], name: "test_arm_killswitch.py" },
  { args: [], name: "test_order_policy.py" },
  { args: [], name: "test_order_policy_v3.py" },
  { args: [], name: "test_no_signal_intake.py" },
  { args: [], name: "test_transmit_disabled.py" },
  // Not a broker-safety suite: the health alert names each state it cannot decide
  // (card vertex-status-b1-quantvps). Runs here because it shares this runner.
  { args: [], name: "test_nautilus_health_alert.py" },
  {
    args: [
      "OwnedRuntimeTests",
      "ManifestTests",
      "HostConfigTests",
      "HttpJsonRedirectTest",
      "ArmStateTests",
      // Only the arm checks of VerifyLogicTests: its Docker template test skips
      // where Docker runs no container, and a skip fails the bare-OK check.
      "VerifyLogicTests.test_no_arm_record_checks_both_paths",
      "VerifyLogicTests.test_signer_audit_digest_compared",
      "VerifyLogicTests.test_arm_mark_dirs_checked",
      "RunLiveArmTests",
      "RigScriptTests",
      "SwitchWindowTest",
    ],
    name: "test_exec_node.py",
  },
];
const PYTHON_TIMEOUT_MS = 120_000;

describe.each(SUITES)("exec-node $name", ({ name, args }) => {
  it("passes under python3", { timeout: PYTHON_TIMEOUT_MS + 30_000 }, () => {
    // -B: no __pycache__ under runtime/ (test_exec_node.py lists that tree).
    const result = spawnSync(
      "python3",
      ["-B", "-I", "-W", "ignore", name, ...args],
      {
        cwd: here,
        encoding: "utf8",
        timeout: PYTHON_TIMEOUT_MS,
      }
    );
    expect(result.error).toBeUndefined();
    expect(result.status, `${result.stdout}\n${result.stderr}`).toBe(0);
    expect(result.stderr).toMatch(/^OK$/mu);
  });
});
