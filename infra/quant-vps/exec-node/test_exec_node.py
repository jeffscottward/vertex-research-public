"""Tests for exec_node.py and the Vertex-owned exec node runtime files.

Run: python3 -W ignore infra/quant-vps/exec-node/test_exec_node.py
The compose test runs real `docker compose config` when Docker Compose is installed (QuantVPS, rig).
"""

import argparse
import copy
import datetime as _dt
import hashlib
import json
import os
import shutil
import stat
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path
from unittest import mock

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
import exec_node as en  # noqa: E402

RUNTIME = HERE / "runtime"
OLD = "/opt/vertex-quant"
NEW = "/opt/vertex-exec-node"


def sha(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def compose_config(root: str) -> dict:
    """Shape of `docker compose config --format json` for the exec node (values are fakes)."""
    services = {}
    for svc in en.SERVICES:
        services[svc] = {
            "image": f"img/{svc}",
            "networks": {"prototype": None},
            "environment": {"SECRET_LIKE": "s3cr3t-value"},
        }
    services["postgres"]["volumes"] = [{"type": "bind", "source": f"{root}/data/postgres", "target": "/var/lib/x"}]
    services["watchdog"]["volumes"] = [{"type": "bind", "source": f"{root}/watchdog", "target": "/app/watchdog"}]
    services["nautilus-trader"]["build"] = {"context": root, "dockerfile": "nautilus/Dockerfile"}
    return {
        "name": en.PROJECT,
        "services": services,
        "networks": {"prototype": {"name": en.PROJECT + "_prototype", "driver": "bridge"}},
    }


HASHES = {svc: f"h-{svc}" for svc in en.SERVICES}


def new_hashes() -> dict:
    changed = dict(HASHES)
    for svc in ("postgres", "watchdog", "nautilus-trader"):
        changed[svc] = "x-" + svc
    return changed


class GateTests(unittest.TestCase):
    def test_only_path_changes_pass_and_names_are_identical(self):
        result = en.gate(compose_config(OLD), compose_config(NEW), HASHES, new_hashes(), OLD, NEW)
        self.assertTrue(result["ok"], result["problems"])
        self.assertEqual(result["project"], "ibkr-nautilus-exec-node")
        self.assertEqual(result["networks"], {"prototype": "ibkr-nautilus-exec-node_prototype"})
        self.assertEqual(result["containers"]["ib-gateway"], "ibkr-nautilus-exec-node-ib-gateway-1")
        self.assertIn("ib-gateway", result["kept"])
        self.assertIn("services.postgres.volumes[0].source", result["pathChanges"])

    def test_project_name_change_blocks(self):
        new = compose_config(NEW)
        new["name"] = "vertex-exec-node"
        new["networks"]["prototype"]["name"] = "vertex-exec-node_prototype"
        result = en.gate(compose_config(OLD), new, HASHES, new_hashes(), OLD, NEW)
        self.assertFalse(result["ok"])
        self.assertTrue(any("project name" in p for p in result["problems"]))
        self.assertIn("container names differ", result["problems"])
        self.assertIn("network names differ", result["problems"])

    def test_named_volume_blocks(self):
        # The owned compose file defines no named volume; a root that adds one is refused.
        new = compose_config(NEW)
        new["volumes"] = {"extra_data": {"name": "other_extra_data"}}
        result = en.gate(compose_config(OLD), new, HASHES, new_hashes(), OLD, NEW)
        self.assertIn("volume names differ", result["problems"])
        self.assertTrue(any("volume names differ from" in p for p in result["problems"]))

    def test_container_name_override_blocks(self):
        new = compose_config(NEW)
        new["services"]["ib-gateway"]["container_name"] = "ib-gateway"
        result = en.gate(compose_config(OLD), new, HASHES, new_hashes(), OLD, NEW)
        self.assertIn("container names differ", result["problems"])

    def test_non_path_value_change_blocks_without_printing_the_value(self):
        new = compose_config(NEW)
        new["services"]["watchdog"]["environment"]["SECRET_LIKE"] = "other-secret-value"
        result = en.gate(compose_config(OLD), new, HASHES, new_hashes(), OLD, NEW)
        self.assertFalse(result["ok"])
        text = json.dumps(result)
        self.assertIn("services.watchdog.environment.SECRET_LIKE", text)
        self.assertNotIn("other-secret-value", text)
        self.assertNotIn("s3cr3t-value", text)

    def test_image_change_blocks(self):
        new = compose_config(NEW)
        new["services"]["ib-gateway"]["image"] = "gnzsnz/ib-gateway:latest"
        result = en.gate(compose_config(OLD), new, HASHES, new_hashes(), OLD, NEW)
        self.assertIn("images differ", result["problems"])

    def test_gateway_recreate_blocks(self):
        hashes = new_hashes()
        hashes["ib-gateway"] = "changed"
        result = en.gate(compose_config(OLD), compose_config(NEW), HASHES, hashes, OLD, NEW)
        self.assertFalse(result["ok"])
        self.assertTrue(any("ib-gateway config hash" in p for p in result["problems"]))

    def test_missing_service_blocks(self):
        new = compose_config(NEW)
        del new["services"]["netdata"]
        result = en.gate(compose_config(OLD), new, HASHES, new_hashes(), OLD, NEW)
        self.assertFalse(result["ok"])

    def test_unpinned_project_name_must_match(self):
        result = en.gate(compose_config(OLD), compose_config(NEW), HASHES, new_hashes(), OLD, NEW,
                         {"old": en.PROJECT, "new": "vertex-exec-node"})
        self.assertFalse(result["ok"])
        self.assertTrue(any("without -p" in p for p in result["problems"]))

    def test_running_gateway_hash_must_match_the_new_root(self):
        ok = en.gate(compose_config(OLD), compose_config(NEW), HASHES, new_hashes(), OLD, NEW,
                     None, {"ib-gateway": HASHES["ib-gateway"]})
        self.assertTrue(ok["ok"], ok["problems"])
        bad = en.gate(compose_config(OLD), compose_config(NEW), HASHES, new_hashes(), OLD, NEW,
                      None, {"ib-gateway": "stale-label"})
        self.assertIn("running ib-gateway config hash differs from the new root", bad["problems"])
        missing = en.gate(compose_config(OLD), compose_config(NEW), HASHES, new_hashes(), OLD, NEW,
                          None, {"ib-gateway": None})
        self.assertFalse(missing["ok"])

    def test_retired_env_is_ignored_in_the_old_root_and_refused_in_the_new(self):
        old = compose_config(OLD)
        old["services"]["nautilus-trader"]["environment"]["CHARAN_TRADE_INTENTS_ENABLED"] = "false"
        old["services"]["nautilus-trader"]["environment"]["PORTFOLIO_AUTH_PASSWORD"] = "retired-pw-value"
        old["services"]["watchdog"]["environment"]["CHARAN_LIVE_TRANSMIT_ENABLED"] = "false"
        result = en.gate(old, compose_config(NEW), HASHES, new_hashes(), OLD, NEW)
        self.assertTrue(result["ok"], result["problems"])
        new = compose_config(NEW)
        new["services"]["watchdog"]["environment"]["CHARAN_LIVE_TRANSMIT_ENABLED"] = "retired-flag-value"
        result = en.gate(compose_config(OLD), new, HASHES, new_hashes(), OLD, NEW)
        self.assertFalse(result["ok"])
        self.assertIn("services.watchdog.environment.CHARAN_LIVE_TRANSMIT_ENABLED", " ".join(result["problems"]))
        self.assertNotIn("retired-flag-value", json.dumps(result))

    def test_retired_login_keys_are_ignored_for_the_node_only(self):
        old = compose_config(OLD)
        old["services"]["watchdog"]["environment"]["PORTFOLIO_AUTH_PASSWORD"] = "pw-value"
        result = en.gate(old, compose_config(NEW), HASHES, new_hashes(), OLD, NEW)
        self.assertFalse(result["ok"])
        self.assertIn("services.watchdog.environment.PORTFOLIO_AUTH_PASSWORD", " ".join(result["problems"]))

    def test_removed_files_in_the_new_root_block(self):
        result = en.gate(compose_config(OLD), compose_config(NEW), HASHES, new_hashes(), OLD, NEW,
                         None, None, ["src/signal-chart-view.ts: present (removed)"])
        self.assertFalse(result["ok"])
        self.assertIn("new root src/signal-chart-view.ts: present (removed)", result["problems"])

    def test_parse_hashes(self):
        self.assertEqual(en.parse_hashes("redis abc\npostgres def\n\n"), {"redis": "abc", "postgres": "def"})


@unittest.skipUnless(shutil.which("docker") and subprocess.run(
    ["docker", "compose", "version"], capture_output=True).returncode == 0, "docker compose not installed")
class RealComposeTests(unittest.TestCase):
    """Real `docker compose config` on the owned compose file in two roots: only paths may differ."""

    def make_root(self, base: Path, name: str) -> Path:
        root = base / name
        root.mkdir()
        shutil.copy(RUNTIME / "docker-compose.yml", root / "docker-compose.yml")
        (root / ".env").write_text(f"VERTEX_QUANT_HOST_ROOT={root}\nTWS_USERID=fake\nIBKR_TRADING_MODE=live\n"
                                   "REDIS_PASSWORD=fake-redis\nPOSTGRES_PASSWORD=fake-postgres\n")
        return root

    def test_gate_passes_for_the_owned_compose_file(self):
        with tempfile.TemporaryDirectory() as tmp:
            old = self.make_root(Path(tmp), "old")
            new = self.make_root(Path(tmp), "new")
            result = en.run_gate(en.Runner(), str(old), str(new), check_running=False)
            self.assertTrue(result["ok"], result["problems"])
            self.assertEqual(result["volumes"], en.EXPECTED_VOLUMES)
            self.assertIn("ib-gateway", result["kept"])
            self.assertIn("postgres", result["recreate"])

    def test_compose_fails_fast_without_database_secrets(self):
        for missing in ("REDIS_PASSWORD", "POSTGRES_PASSWORD"):
            with tempfile.TemporaryDirectory() as tmp:
                root = self.make_root(Path(tmp), "root")
                env_file = root / ".env"
                env_file.write_text("".join(line + "\n" for line in env_file.read_text().splitlines()
                                            if not line.startswith(missing + "=")))
                proc = subprocess.run(["docker", "compose", "--project-directory", str(root), "config", "-q"],
                                      capture_output=True, text=True, env={"PATH": os.environ.get("PATH", "")})
                self.assertNotEqual(proc.returncode, 0, missing)
                self.assertIn(missing, proc.stderr)


class EnvTests(unittest.TestCase):
    def test_rewrite_replaces_the_one_host_root_line(self):
        text = "A=1\nVERTEX_QUANT_HOST_ROOT=/opt/vertex-quant\nB=two\n"
        self.assertEqual(en.rewrite_env(text, OLD, NEW), "A=1\nVERTEX_QUANT_HOST_ROOT=/opt/vertex-exec-node\nB=two\n")

    def test_rewrite_refuses_missing_or_duplicate_key(self):
        with self.assertRaises(en.ExecNodeError):
            en.rewrite_env("A=1\n", OLD, NEW)
        with self.assertRaises(en.ExecNodeError):
            en.rewrite_env("VERTEX_QUANT_HOST_ROOT=a\nVERTEX_QUANT_HOST_ROOT=b\n", OLD, NEW)

    def test_rewrite_refuses_other_old_root_lines_and_hides_values(self):
        with self.assertRaises(en.ExecNodeError) as ctx:
            en.rewrite_env("VERTEX_QUANT_HOST_ROOT=x\nTOKEN_PATH=/opt/vertex-quant/secret-value\n", OLD, NEW)
        self.assertIn("line(s) 2", str(ctx.exception))
        self.assertNotIn("secret-value", str(ctx.exception))


class ManifestTests(unittest.TestCase):
    def test_load_manifest(self):
        digest = "a" * 64
        self.assertEqual(en.load_manifest(f"{digest}  scripts/x.sh\n\n"), {"scripts/x.sh": digest})

    def test_load_manifest_rejects_unsafe_paths_and_bad_lines(self):
        for text in ("a" * 64 + "  ../x\n", "a" * 64 + "  /etc/x\n", "zz  x\n", "a" * 64 + " x\n",
                     "a" * 64 + "  x\n" + "b" * 64 + "  x\n"):
            with self.assertRaises(en.ExecNodeError):
                en.load_manifest(text)

    def test_committed_manifest_is_valid_and_covers_the_runtime(self):
        manifest = en.load_manifest((HERE / "frozen-manifest.sha256").read_text())
        self.assertGreater(len(manifest), 400)
        for rel in ("docker-compose.yml", "nautilus/Dockerfile", "portfolio-ui/server.mjs", "deploy/Caddyfile",
                    "scripts/request-ibkr-2fa-until-ready.sh", "watchdog/watchdog.py", ".env.example"):
            self.assertIn(rel, manifest)
        self.assertFalse(any(en.excluded(rel.split("/")[0]) for rel in manifest))


class OwnedRuntimeTests(unittest.TestCase):
    """The owned overlay is the frozen runtime except the documented path changes and one reader fix."""

    manifest = en.load_manifest((HERE / "frozen-manifest.sha256").read_text())
    unchanged = (
        "watchdog/Dockerfile",
        "watchdog/__init__.py",
        "watchdog/requirements.txt",
        "scripts/request-ibkr-2fa-until-ready.sh",
        "scripts/ibkr-account-heartbeat.sh",
        "scripts/ibkr-account-heartbeat-pm2.sh",
        "scripts/lib.sh",
        "scripts/load-env-defaults.sh",
        "scripts/healthcheck.sh",
    )
    path_changed: tuple[str, ...] = ()
    # Owner rule 2026-11-11 (card vertex-no-unknown-status; card vertex-status-b1-quantvps): the health
    # alert names each state it cannot decide (no arm state, no Docker healthcheck) with its cause, the
    # last known arm state and the last healthy check, instead of "unknown". It also changed the root
    # path like nautilus-arm.sh. Card ibkr-drop-1845 (2026-11-15): it also alerts once when the
    # watchdog's IB Gateway API check fails 5 minutes in a row (the Sunday IBC auto-restart needs a
    # 2FA login) and once on recovery; read-only. Card vertex-gateway-alert-lost-ibkr (2026-12-31): it also
    # alerts when the gateway has lost IBKR (from the portfolio monitor). Test: test_nautilus_health_alert.py.
    status_text_fix = {
        "scripts/nautilus_health_alert.py": "50370e37254ca44ab97611277dbe5e01a4689e8e0b09bfb791cf1517d17eff5a",
    }
    # The live tree paired the new snapshot script with an old reader (TypeError on
    # market_values_timeout_seconds), so the 2FA readiness check always failed. The owned reader is
    # vertex-quant commit ef1b38b (merged to its main), a superset of the frozen one. It also
    # records each position's tradingClass (not in the v1 JSON shape) for the class sidecar below.
    reader_fix = {"nautilus/ibkr_account.py": "d65e0d32247bee9e0734cf35eaadbfa66e30caa4ed6655d1d50f5d344794e9c3"}

    # Signed arm record with a 7-day lifetime: only the host arm signer writes arm/ARMED (Ed25519,
    # nautilus-arm-record-v2); the gate verifies it with openssl, refuses risk-adding orders after
    # expires_at and treats a record issued at or before any void mark as void. The node and the
    # watchdog raise their own void mark while the kill switch exists, so removing the kill switch
    # never re-arms the node. arm_cli.py has no arm command; nautilus-arm.sh runs the host signer
    # for arm and disarm; arm_record_common.py is shared by the gate, the watchdog and the signer.
    # Tests: test_arm_record.py, test_arm_killswitch.py. arm_gate.py also carries the options-only, defined-risk order
    # policy in place_order (owner rule 2026-11-04: options only, risk always defined, max loss per
    # order <= 2% NLV, one working close per contract). Test: test_order_policy.py.
    # Order policy v3 (owner decision 2026-11-11, card vertex-golive-spread-gate): defined-risk vertical
    # spreads as one BAG order, behind NAUTILUS_ORDER_POLICY_ALLOW_DEFINED_RISK_SPREADS (off by default;
    # off is the v2 behaviour), with per-name and total open-risk caps. Test: test_order_policy_v3.py.
    # The frozen close transmit script called client.placeOrder directly (gate bypass); the owned
    # refusal, now scripts/position_close.py (card move-close-off-charan-scripts), refuses every run.
    # Test: test_transmit_disabled.py.
    # scripts/ibkr_account_snapshot.py also writes ibkr-account-classes.json (conId/tradingClass per
    # position) beside each snapshot, which keeps the v1 shape that staged protection checks key by
    # key. arm_gate.py needs it to tell option classes apart. Test: test_order_policy.py.
    safety_fix = {
        "watchdog/watchdog.py": "817f93371aac2869a5be7f43929648b7a27858d87b291256a8e02da00df14b2f",
        "watchdog/arm_record_common.py": "77a33901eeda1c1be946bacb83894f0ba9496a758e1640e884ce0069cd950293",
        "nautilus/arm_gate.py": "4bcb9a281abec50da55136912ac363a80ca3052f2a1993084ff0f55d1bd5b727",
        "nautilus/arm_cli.py": "1b67e24d87940142dc1bc1a5dae843584c851634d321139b593cace9c39256b7",
        "nautilus/arm_record_common.py": "77a33901eeda1c1be946bacb83894f0ba9496a758e1640e884ce0069cd950293",
        "scripts/nautilus-arm.sh": "d28d497951d575bf16fdddd203b534ec683ac5cf3c28bc7942411911a88a57f3",
        "scripts/ibkr_account_snapshot.py": "42265a912c610a676c604692437d68612642884f6d1e20f7de3d82a87d35d2f4",
        "scripts/position_close.py": "c4052f9678f89bf0304807897c4c656674a117fc2e86fbc768bd97af50ecad7c",
    }

    # Owner 2026-11-04 (card remove-charan-signals): the node has no trade-intent source. run_live.py
    # no longer imports nautilus/charan.py or polls the CHARAN Discord signal feed; the node only runs
    # health, IBKR connection state, the arm gate and protection. Test: test_no_signal_intake.py.
    # docker-compose.yml drops every CHARAN_* variable (nautilus-trader, watchdog, portfolio-ui) and the
    # portfolio-ui login that nautilus-trader received only for the retired intake's 2FA trigger. The gate
    # ignores those keys in the old root (en.retired_env). watchdog.py drops the CHARAN_* settings and the
    # CHARAN_LIVE_TRANSMIT_ENABLED term of live_broker_enabled (safety_fix digest above).
    # docker-compose.yml also passes the order policy v3 switch and the total open-risk cap (with its
    # source) to nautilus-trader; all three are empty by default (card vertex-golive-spread-gate).
    # It also passes TWS_COLD_RESTART to ib-gateway (IBC weekly cold restart; owner 2026-11-16, card
    # ibkr-weekly-cold-restart); empty by default. Redis requires a password and Postgres has no
    # dev fallback password; both come from the root .env (card sec20-exec-node-db-hardening).
    # Signed arm record (7-day lifetime): nautilus-trader reads the record, public key and host void mark
    # from arm/ (read-only) and the void marks from arm-state/; the watchdog writes only its own mark.
    # run_live.py observes the arm state at start (retrying a signature check that could not run), on the
    # heartbeat, on /health and after its synthetic-stop kill switch, and starts the protection daemons
    # when armed or close-only. Tests: test_compose_mounts_arm_dirs, compose-invariants.test.ts,
    # RunLiveArmTests.
    signal_removal = {
        "nautilus/run_live.py": "bdc635cb151bc4d86cadf42f39ca018d038cae115f875186d75a3ab2a3c90e48",
        "docker-compose.yml": "f1a4b30fc0b517383531bf395f7d5d13a7c13cf623ea641dbfe4f22e3d03fe90",
    }
    # 2026-11-29: the compose file defines seven services and no named volume, pins every external
    # image to a digest and sets memory, swap, CPU, process and OOM-score limits on every service.
    # The socket bind for the watchdog restart path is the opt-in second compose file below (an
    # owned file that is not in the frozen manifest). Test: compose-invariants.test.ts.
    opt_in = {
        "docker-compose.watchdog-docker.yml": "28f2982d91279906ffcdc290399d779c80966851a3397146444c9122c8ea9bae",
    }

    def test_compose_has_no_retired_environment(self):
        text = (RUNTIME / "docker-compose.yml").read_text()
        self.assertNotIn("charan", text.lower())
        self.assertNotIn("PORTFOLIO_AUTH", text.split("  nautilus-trader:")[1].split("  watchdog:")[0])

    def test_ib_gateway_image_is_pinned_to_a_digest(self):
        # Card ib-gateway-image-pin: a floating tag restarted the gateway mid-session on 2026-11-25.
        text = (RUNTIME / "docker-compose.yml").read_text()
        gateway = text.split("  ib-gateway:")[1].split("\n  nautilus-trader:")[0]
        self.assertRegex(gateway, r"\n    image: gnzsnz/ib-gateway@sha256:[0-9a-f]{64}\n")

    def test_compose_requires_database_secrets(self):
        text = (RUNTIME / "docker-compose.yml").read_text()
        self.assertNotIn("dev_only", text)
        redis = text.split("  redis:")[1].split("  postgres:")[0]
        self.assertIn("requirepass $$REDIS_PASSWORD", redis)
        self.assertIn("REDISCLI_AUTH: ${REDIS_PASSWORD:?", redis)
        self.assertIn("POSTGRES_PASSWORD: ${POSTGRES_PASSWORD:?", text)
        for service in ("  nautilus-trader:", "  watchdog:"):
            block = text.split(service)[1]
            self.assertIn("redis://:${REDIS_PASSWORD:?", block.split("      REDIS_URL: ")[1].split("\n")[0])
            self.assertIn(":${POSTGRES_PASSWORD:?", block.split("      POSTGRES_URL: ")[1].split("\n")[0])
            # No ${REDIS_URL:-...}/${POSTGRES_URL:-...} override: an exported dev URL must not win.
            self.assertTrue(block.split("      REDIS_URL: ")[1].startswith("redis://"))
            self.assertTrue(block.split("      POSTGRES_URL: ")[1].startswith("postgresql://"))

    def test_owned_runtime_names_no_signal_intake(self):
        # run_live.py keeps only the legacy config key name (test_no_signal_intake.py).
        for path in sorted(RUNTIME.rglob("*")):
            if path.is_file() and path != RUNTIME / "nautilus" / "run_live.py":
                self.assertNotIn("charan", path.read_text(errors="replace").lower(), str(path))

    def test_removed_files_are_frozen_files(self):
        self.assertEqual(len(set(en.REMOVED)), len(en.REMOVED))
        for rel in en.REMOVED:
            self.assertIn(rel, self.manifest, rel)
            self.assertNotIn(rel, en.owned_files(RUNTIME), rel)

    def test_live_dependencies_are_not_removed(self):
        # Frozen files that a staged root keeps (see en.REMOVED).
        for rel in ("src/signal-event-parser.ts", "src/update-market-data.ts", "portfolio-ui/server.mjs"):
            self.assertIn(rel, self.manifest, rel)
            self.assertNotIn(rel, en.REMOVED, rel)

    def test_signal_removal_files_are_pinned(self):
        for rel, digest in self.signal_removal.items():
            self.assertEqual(en.sha256_file(RUNTIME / rel), digest, rel)
            self.assertNotEqual(digest, self.manifest[rel], rel)

    def test_opt_in_files_are_pinned_and_new(self):
        for rel, digest in self.opt_in.items():
            self.assertEqual(en.sha256_file(RUNTIME / rel), digest, rel)
            self.assertNotIn(rel, self.manifest, rel)

    def test_base_compose_file_mounts_no_docker_socket(self):
        self.assertNotIn("docker.sock", (RUNTIME / "docker-compose.yml").read_text())
        self.assertIn("/var/run/docker.sock", (RUNTIME / "docker-compose.watchdog-docker.yml").read_text())

    def test_compose_mounts_arm_dirs(self):
        text = (RUNTIME / "docker-compose.yml").read_text()
        root = "${VERTEX_QUANT_HOST_ROOT:-.}"
        for line in (f"{root}/arm:/app/arm:ro", f"{root}/arm-state/node:/app/arm-state/node",
                     f"{root}/arm-state/watchdog:/app/arm-state/watchdog:ro",
                     f"{root}/arm-state/watchdog:/app/arm-state/watchdog\n"):
            self.assertEqual(text.count(f"- {line}"), 1, line)
        self.assertEqual(text.count(f"{root}/arm:"), 1)
        self.assertIn("NAUTILUS_ARMED_PATH: /app/arm/ARMED\n", text)
        self.assertNotIn("/app/data/nautilus/ARMED", text)
        self.assertEqual(text.count("NAUTILUS_ARM_WATCHDOG_VOID_PATH: /app/arm-state/watchdog/VOID_BEFORE"), 2)

    def test_status_text_fix_files_are_pinned(self):
        for rel, digest in self.status_text_fix.items():
            self.assertEqual(en.sha256_file(RUNTIME / rel), digest, rel)
            self.assertNotEqual(digest, self.manifest[rel], rel)

    def test_safety_fix_files_are_pinned(self):
        for rel, digest in self.safety_fix.items():
            self.assertEqual(en.sha256_file(RUNTIME / rel), digest, rel)
            # scripts/position_close.py is a new owned path, not a frozen file.
            self.assertNotEqual(digest, self.manifest.get(rel), rel)

    def test_reader_fix_matches_the_snapshot_script(self):
        for rel, digest in self.reader_fix.items():
            self.assertEqual(en.sha256_file(RUNTIME / rel), digest)
            self.assertNotEqual(digest, self.manifest[rel])
        reader = (RUNTIME / "nautilus" / "ibkr_account.py").read_text()
        script = (RUNTIME / "scripts" / "ibkr_account_snapshot.py").read_text()
        self.assertIn("client_options[\"market_values_timeout_seconds\"]", script)
        self.assertIn("market_values_timeout_seconds", reader)
        frozen_names = {"mask_account", "account_fingerprint", "IbkrOrderCancelClient", "sanitize_account_references",
                        "IbkrAccountSnapshotClient"}
        for name in frozen_names:
            self.assertRegex(reader, rf"\n(def|class) {name}\b", name)

    def test_unchanged_files_equal_the_frozen_bytes(self):
        for rel in self.unchanged:
            self.assertEqual(en.sha256_file(RUNTIME / rel), self.manifest[rel], rel)

    def test_path_changed_files_differ_only_by_the_root(self):
        for rel in self.path_changed:
            text = (RUNTIME / rel).read_text()
            self.assertNotEqual(en.sha256_file(RUNTIME / rel), self.manifest[rel])
            self.assertEqual(sha(text.replace(NEW, OLD).encode()), self.manifest[rel], rel)

    def test_overlay_is_exactly_the_listed_files(self):
        listed = (set(self.unchanged) | set(self.path_changed) | set(self.status_text_fix) | set(self.reader_fix)
                  | set(self.safety_fix) | set(self.signal_removal) | set(self.opt_in) | {"watchdog/.gitkeep"})
        self.assertEqual(set(en.owned_files(RUNTIME)), listed)

    def test_compose_keeps_the_project_name(self):
        first = (RUNTIME / "docker-compose.yml").read_text().splitlines()[0]
        self.assertEqual(first, "name: ibkr-nautilus-exec-node")

    def test_no_owned_file_names_the_old_root(self):
        for base in (RUNTIME, HERE / "systemd", HERE / "consumers"):
            for path in base.rglob("*"):
                if path.is_file():
                    self.assertNotIn(OLD, path.read_text(errors="replace"), str(path))

    def test_units_and_consumers_name_the_new_root(self):
        node = (HERE / "systemd" / "vertex-nautilus-node.service").read_text()
        self.assertIn(f"WorkingDirectory={NEW}\n", node)
        self.assertIn("docker compose -p ibkr-nautilus-exec-node up -d --no-build --no-recreate nautilus-trader", node)
        forced = (HERE / "consumers" / "ibkr-monitor-forced-2fa.sh").read_text()
        self.assertIn(f"cd {NEW} ||", forced)
        for unit in en.UNITS:
            self.assertTrue((HERE / "systemd" / unit).is_file(), unit)

    def test_repo_consumers_name_the_new_root(self):
        recovery = (HERE.parent / "recovery" / "vertex_ibkr_recovery.py").read_text()
        self.assertIn(f'SCRIPT = "{NEW}/scripts/request-ibkr-2fa-until-ready.sh"', recovery)
        self.assertIn(f'SCRIPT_CWD = "{NEW}"', recovery)
        self.assertNotIn(OLD, recovery)
        self.assertIn(f'ROOT = "{NEW}"', (HERE.parent / "status" / "collect.py").read_text())
        for rel in en.CONSUMERS:
            self.assertTrue((HERE.parent / rel).is_file(), rel)


class TwoFactorScriptTests(unittest.TestCase):
    """IBKR readiness is the account snapshot only; Nautilus health never decides it."""

    def run_check(self, snapshot_exit: int, health_exit: int) -> subprocess.CompletedProcess:
        tmp = tempfile.mkdtemp()
        self.addCleanup(shutil.rmtree, tmp)
        shutil.copytree(RUNTIME / "scripts", Path(tmp) / "scripts")
        env = {
            "PATH": os.environ["PATH"],
            "HOME": tmp,
            "IBKR_2FA_TEST_MODE": "true",
            "IBKR_2FA_SKIP_LOAD_ENV": "true",
            "IBKR_2FA_NOTIFY_ENABLED": "0",
            "IBKR_2FA_ACCOUNT_SNAPSHOT_COMMAND": f"exit {snapshot_exit}",
            "IBKR_2FA_HEALTHCHECK_COMMAND": f"exit {health_exit}",
        }
        return subprocess.run(
            ["bash", str(Path(tmp) / "scripts" / "request-ibkr-2fa-until-ready.sh"), "--check-only"],
            env=env, capture_output=True, text=True, timeout=60,
        )

    def test_snapshot_ok_and_nautilus_down_is_ready(self):
        result = self.run_check(0, 1)
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        self.assertIn("non-blocking", result.stdout + result.stderr)

    def test_snapshot_failure_is_not_ready_even_with_nautilus_ok(self):
        self.assertNotEqual(self.run_check(1, 0).returncode, 0)


class StageTests(unittest.TestCase):
    def setUp(self):
        self.tmp = Path(tempfile.mkdtemp())
        self.addCleanup(shutil.rmtree, self.tmp)
        self.source = self.tmp / "opt" / "vertex-quant"
        self.target = self.tmp / "opt" / "vertex-exec-node"
        files = {
            "docker-compose.yml": "old compose\n",
            "scripts/run.sh": "#!/bin/sh\n",
            "scripts/owned.sh": "frozen owned\n",
            "portfolio-ui/server.mjs": "server\n",
        }
        for rel, text in files.items():
            (self.source / rel).parent.mkdir(parents=True, exist_ok=True)
            (self.source / rel).write_text(text)
        (self.source / "portfolio-ui" / "node_modules").mkdir()
        (self.source / "portfolio-ui" / "node_modules" / "dep.js").write_text("dep\n")
        os.symlink("server.mjs", self.source / "portfolio-ui" / "link.mjs")
        (self.source / ".env").write_text(f"A=1\nVERTEX_QUANT_HOST_ROOT={self.source}\n")
        (self.source / ".env.bak-20261026").write_text("old secret\n")
        (self.source / "data" / "postgres").mkdir(parents=True)
        (self.source / "data" / "postgres" / "PG_VERSION").write_text("16\n")
        (self.source / ".git").mkdir()
        (self.source / "backups").mkdir()
        self.manifest = {rel: sha(text.encode()) for rel, text in files.items()}
        self.bundle = self.tmp / "bundle"
        (self.bundle / "exec-node" / "runtime" / "scripts").mkdir(parents=True)
        (self.bundle / "exec-node" / "runtime" / "scripts" / "owned.sh").write_text("vertex owned\n")

    def test_stage_builds_the_new_root_without_state_or_secret_backups(self):
        result = en.stage(self.source, self.target, self.bundle, self.manifest, "abc123")
        self.assertEqual(result["ownedFiles"], 1)
        self.assertEqual((self.target / "scripts" / "owned.sh").read_text(), "vertex owned\n")
        self.assertEqual((self.target / "scripts" / "run.sh").read_text(), "#!/bin/sh\n")
        self.assertEqual((self.target / "portfolio-ui" / "node_modules" / "dep.js").read_text(), "dep\n")
        self.assertTrue((self.target / "portfolio-ui" / "link.mjs").is_symlink())
        for absent in ("data", ".git", "backups", ".env.bak-20261026"):
            self.assertFalse((self.target / absent).exists(), absent)
        env = self.target / ".env"
        self.assertEqual(env.read_text(), f"A=1\nVERTEX_QUANT_HOST_ROOT={self.target}\n")
        self.assertEqual(stat.S_IMODE(env.stat().st_mode), 0o600)
        release = json.loads((self.target / en.RELEASE_FILE).read_text())
        self.assertEqual(release["vertexResearchCommit"], "abc123")
        self.assertEqual(list(release["ownedFiles"]), ["scripts/owned.sh"])
        self.assertTrue((self.source / "data" / "postgres" / "PG_VERSION").is_file(), "source state untouched")
        self.assertEqual(en.verify_staged(self.target, self.manifest, en.owned_files(self.bundle / "exec-node" / "runtime")), [])

    def test_stage_leaves_portfolio_ui_state_behind(self):
        (self.source / "portfolio-ui" / "data").mkdir()
        (self.source / "portfolio-ui" / "data" / "KILL_SWITCH").write_text("engaged\n")
        en.stage(self.source, self.target, self.bundle, self.manifest, "a")
        self.assertFalse((self.target / "portfolio-ui" / "data").exists())
        self.assertTrue((self.source / "portfolio-ui" / "data" / "KILL_SWITCH").is_file())

    def test_stage_is_idempotent(self):
        en.stage(self.source, self.target, self.bundle, self.manifest, "a")
        en.stage(self.source, self.target, self.bundle, self.manifest, "b")
        self.assertEqual(json.loads((self.target / en.RELEASE_FILE).read_text())["vertexResearchCommit"], "b")
        leftovers = [p.name for p in self.target.parent.iterdir() if ".stage-" in p.name or ".prev-" in p.name]
        self.assertEqual(leftovers, [])

    def test_stage_refuses_a_drifted_source(self):
        (self.source / "scripts" / "run.sh").write_text("edited\n")
        with self.assertRaises(en.ExecNodeError) as ctx:
            en.stage(self.source, self.target, self.bundle, self.manifest, "a")
        self.assertIn("scripts/run.sh: changed", str(ctx.exception))
        self.assertFalse(self.target.exists())

    def test_stage_leaves_removed_files_behind(self):
        removed = {"scripts/approve_charan_drafts.py": "retired\n", "src/signal-chart-view.ts": "retired\n"}
        for rel, text in removed.items():
            (self.source / rel).parent.mkdir(parents=True, exist_ok=True)
            (self.source / rel).write_text(text)
            self.manifest[rel] = sha(text.encode())
        result = en.stage(self.source, self.target, self.bundle, self.manifest, "a")
        self.assertEqual(result["frozenFiles"], len(self.manifest))
        for rel in removed:
            self.assertFalse((self.target / rel).exists(), rel)
            self.assertTrue((self.source / rel).is_file(), "frozen source untouched")
        self.assertTrue((self.target / "scripts" / "run.sh").is_file())
        overlay = en.owned_files(self.bundle / "exec-node" / "runtime")
        self.assertEqual(en.verify_staged(self.target, self.manifest, overlay), [])
        (self.target / "src" / "signal-chart-view.ts").parent.mkdir(exist_ok=True)
        (self.target / "src" / "signal-chart-view.ts").write_text("retired\n")
        self.assertEqual(en.verify_staged(self.target, self.manifest, overlay),
                         ["src/signal-chart-view.ts: present (removed)"])

    def test_stage_refuses_after_the_switch(self):
        (self.target / "data").mkdir(parents=True)
        with self.assertRaises(en.ExecNodeError):
            en.stage(self.source, self.target, self.bundle, self.manifest, "a")


class PlanTests(unittest.TestCase):
    move_data = [en.MOVE, f"{OLD}/data", f"{NEW}/data", "required", "strict"]

    def test_switch_never_names_the_gateway_and_renames_state(self):
        plan = en.switch_plan(OLD, NEW, "/bundle", {})
        argvs = [argv for argv, _, _ in plan]
        for argv, cwd, check in plan:
            self.assertTrue(check, argv)
            if argv[:2] == ["docker", "compose"]:
                self.assertEqual(argv[2:4], ["-p", "ibkr-nautilus-exec-node"])
                self.assertNotIn("ib-gateway", argv)
                self.assertNotIn("down", argv)
                self.assertEqual(argv[-len(en.STOP_ORDER):], list(en.STOP_ORDER))
        stops = [(argv, cwd) for argv, cwd, _ in plan if "stop" in argv and argv[0] == "docker"]
        self.assertEqual(stops[0][1], OLD)
        self.assertIn(self.move_data, argvs)
        self.assertIn([en.MOVE, f"{OLD}/portfolio-ui/data", f"{NEW}/portfolio-ui/data", "optional", "strict"], argvs)
        ups = [(argv, cwd) for argv, cwd, _ in plan if "up" in argv]
        self.assertEqual(ups, [(en.compose_argv("up", "-d", "--no-build", *en.STOP_ORDER), NEW)])
        self.assertLess(argvs.index(self.move_data), argvs.index(ups[0][0]))
        self.assertEqual(argvs[0], ["systemctl", "stop", en.RECOVERY_UNIT])
        self.assertEqual(argvs[1][-1], en.FORCED_2FA)
        self.assertIn("paused", argvs[1][-2])
        self.assertLess(argvs.index(argvs[1]), argvs.index(stops[0][0]))
        self.assertEqual(argvs[-1], ["systemctl", "start", en.HEALTH_ALERT_TIMER])

    def test_switch_keeps_the_installed_file_modes(self):
        dest = "/opt/vertex-status/collect.py"
        plan = en.switch_plan(OLD, NEW, "/bundle", {dest: 0o700})
        self.assertIn(["install", "-m", "700", "/bundle/status/collect.py", dest], [a for a, _, _ in plan])

    def test_rollback_mirrors_the_switch_and_tolerates_a_partial_switch(self):
        plan = en.rollback_plan(OLD, NEW, "/backup", "/bundle")
        argvs = [argv for argv, _, _ in plan]
        self.assertIn([en.MOVE, f"{NEW}/data", f"{OLD}/data", "required", "resume"], argvs)
        ups = [(argv, cwd) for argv, cwd, _ in plan if "up" in argv]
        self.assertEqual(ups, [(en.compose_argv("up", "-d", "--no-build", *en.STOP_ORDER), OLD)])
        for unit in en.UNITS:
            self.assertIn(["cp", "-p", f"/backup/units/{unit}", f"{en.SYSTEMD_DIR}/{unit}"], argvs)
        for dest in en.CONSUMERS.values():
            self.assertIn(["cp", "-p", f"/backup/consumers/{Path(dest).name}", dest], argvs)
        self.assertEqual(argvs[1][-2:], [f"/bundle/{en.FORCED_2FA_PAUSED}", en.FORCED_2FA])
        tolerant = [argv for argv, _, check in plan if not check]
        for argv in (["systemctl", "stop", en.RECOVERY_UNIT], ["pm2", "stop", en.PM2_NAME],
                     ["pm2", "delete", en.PM2_NAME]):
            self.assertIn(argv, tolerant)
        self.assertTrue(all(not c for a, _, c in plan if a[:2] == ["docker", "compose"] and "stop" in a))

    def test_dry_run_switch_prints_and_runs_nothing(self):
        lines = []
        runner = en.Runner(dry_run=True, log=lines.append)
        en.execute(runner, en.switch_plan(OLD, NEW, "/bundle", {}), [])
        self.assertTrue(all(line.startswith(("DRY-RUN ", "ok ")) for line in lines))

    def test_tool_never_arms_or_orders(self):
        source = (HERE / "exec_node.py").read_text()
        self.assertIn('"nautilus.arm_cli", "status", "--json"', source)
        for forbidden in ('"nautilus.arm_cli", "arm"', '"arm", "--by"', "arm_cli\", \"arm\"", "placeOrder",
                          "place_order", "down\""):
            self.assertNotIn(forbidden, source)

    def test_switch_moves_arm_state_when_present(self):
        plan = [argv for argv, _, _ in en.switch_plan(OLD, NEW, "/bundle", {})]
        back = [argv for argv, _, _ in en.rollback_plan(OLD, NEW, "/backup", "/bundle")]
        for rel in ("arm", "arm-state"):
            self.assertIn([en.MOVE, f"{OLD}/{rel}", f"{NEW}/{rel}", "optional", "strict"], plan)
            self.assertIn([en.MOVE, f"{NEW}/{rel}", f"{OLD}/{rel}", "optional", "resume"], back)
        ups = [argv for argv in plan if "up" in argv]
        self.assertLess(plan.index([en.MOVE, f"{OLD}/arm", f"{NEW}/arm", "optional", "strict"]), plan.index(ups[0]))

    def test_paused_forced_command_denies(self):
        result = subprocess.run(["sh", str(HERE / "consumers" / "ibkr-monitor-forced-2fa.paused.sh")],
                                env={"SSH_ORIGINAL_COMMAND": "trigger", "PATH": os.environ["PATH"]},
                                capture_output=True, text=True)
        self.assertEqual(result.returncode, 1)


class MoveStateTests(unittest.TestCase):
    def setUp(self):
        self.tmp = Path(tempfile.mkdtemp())
        self.addCleanup(shutil.rmtree, self.tmp)
        self.src, self.dst = str(self.tmp / "a"), str(self.tmp / "b")

    def test_rename_keeps_the_inode(self):
        os.mkdir(self.src)
        Path(self.src, "PG_VERSION").write_text("16\n")
        inode = os.stat(self.src).st_ino
        self.assertEqual(en.move_state(self.src, self.dst, True, False), "moved")
        self.assertEqual(os.stat(self.dst).st_ino, inode)
        self.assertFalse(os.path.exists(self.src))

    def test_both_present_refuses(self):
        os.mkdir(self.src)
        os.mkdir(self.dst)
        with self.assertRaises(en.ExecNodeError):
            en.move_state(self.src, self.dst, True, True)

    def test_resume_accepts_state_already_in_place(self):
        os.mkdir(self.dst)
        self.assertEqual(en.move_state(self.src, self.dst, True, True), "already in place")
        with self.assertRaises(en.ExecNodeError):
            en.move_state(self.src, self.dst, True, False)

    def test_optional_absent_is_skipped_and_required_absent_fails(self):
        self.assertEqual(en.move_state(self.src, self.dst, False, False), "absent")
        with self.assertRaises(en.ExecNodeError):
            en.move_state(self.src, self.dst, True, False)

    def test_execute_runs_the_move_step(self):
        os.mkdir(self.src)
        journal = []
        en.execute(en.Runner(log=lambda _line: None), [([en.MOVE, self.src, self.dst, "required", "strict"], None, True)],
                   journal)
        self.assertEqual(journal[0]["outcome"], "moved")


class HostCheckTests(unittest.TestCase):
    def setUp(self):
        self.tmp = Path(tempfile.mkdtemp())
        self.addCleanup(shutil.rmtree, self.tmp)

    def test_consumer_drift_accepts_only_the_root_swap(self):
        bundle = self.tmp / "bundle"
        (bundle / "status").mkdir(parents=True)
        (bundle / "status" / "collect.py").write_text(f'ROOT = "{NEW}"\n')
        installed = self.tmp / "collect.py"
        installed.write_text(f'ROOT = "{OLD}"\n')
        consumers = dict(en.CONSUMERS)
        try:
            en.CONSUMERS.clear()
            en.CONSUMERS["status/collect.py"] = str(installed)
            self.assertEqual(en.consumer_drift(bundle, OLD, NEW), [])
            installed.write_text(f'ROOT = "{OLD}"\nNEW_ROUTE = 1\n')
            self.assertEqual(len(en.consumer_drift(bundle, OLD, NEW)), 1)
        finally:
            en.CONSUMERS.clear()
            en.CONSUMERS.update(consumers)

    def test_references_skip_rollback_history_and_backups(self):
        (self.tmp / "rollback-1").mkdir()
        (self.tmp / "rollback-1" / "old.py").write_text(f'SCRIPT = "{OLD}/scripts/x"\n')
        (self.tmp / "unit.service.bak").write_text(f"WorkingDirectory={OLD}\n")
        (self.tmp / "live.service").write_text(f"WorkingDirectory={NEW}\n")
        self.assertEqual(en.references([str(self.tmp)], OLD), [])
        (self.tmp / "other.service").write_text(f"WorkingDirectory={OLD}\n")
        self.assertEqual(en.references([str(self.tmp)], OLD), [str(self.tmp / "other.service")])

    def test_two_fa_running_reads_proc_cmdlines(self):
        proc = self.tmp / "proc"
        (proc / "10").mkdir(parents=True)
        (proc / "10" / "cmdline").write_bytes(b"bash\0scripts/other.sh\0")
        self.assertFalse(en.two_fa_running(str(proc)))
        (proc / "11").mkdir()
        (proc / "11" / "cmdline").write_bytes(b"bash\0scripts/request-ibkr-2fa-until-ready.sh\0")
        self.assertTrue(en.two_fa_running(str(proc)))

    def test_build_manifest_pins_code_but_not_state_or_dependencies(self):
        root = self.tmp / "root"
        for rel in ("scripts/a.sh", "data/postgres/x", "portfolio-ui/data/KILL_SWITCH", "portfolio-ui/server.mjs",
                    "node_modules/dep/index.js", "nautilus/__pycache__/m.pyc", ".env", ".git/HEAD"):
            (root / rel).parent.mkdir(parents=True, exist_ok=True)
            (root / rel).write_text("x")
        rels = [line[66:] for line in en.build_manifest(root).splitlines()]
        self.assertEqual(rels, ["portfolio-ui/server.mjs", "scripts/a.sh"])

    def test_compose_env_drops_operator_variables(self):
        os.environ["VERTEX_QUANT_HOST_ROOT"] = "/elsewhere"
        os.environ["IBKR_TRADING_MODE"] = "paper"
        try:
            env = en.compose_env()
            self.assertNotIn("VERTEX_QUANT_HOST_ROOT", env)
            self.assertNotIn("IBKR_TRADING_MODE", env)
            self.assertIn("PATH", env)
        finally:
            del os.environ["VERTEX_QUANT_HOST_ROOT"], os.environ["IBKR_TRADING_MODE"]


class VerifyLogicTests(unittest.TestCase):
    def states(self, **override):
        base = {svc: {"status": "running", "health": "healthy", "configFiles": f"{NEW}/docker-compose.yml"}
                for svc in en.SERVICES}
        base["ib-gateway"]["configFiles"] = f"{OLD}/docker-compose.yml"
        base.update(override)
        return base

    def test_containers_ok_when_all_running_from_the_new_root(self):
        ok, _ = en.evaluate_containers(self.states(), NEW)
        self.assertTrue(ok)

    def test_containers_fail_when_one_is_unhealthy_or_from_the_old_root(self):
        ok, detail = en.evaluate_containers(self.states(watchdog={"status": "running", "health": "unhealthy"}), NEW)
        self.assertFalse(ok)
        self.assertIn("watchdog", detail)
        ok, detail = en.evaluate_containers(
            self.states(redis={"status": "running", "health": "healthy", "configFiles": f"{OLD}/docker-compose.yml"}),
            NEW)
        self.assertFalse(ok)
        self.assertIn("redis=wrong-root", detail)

    def test_containers_may_run_from_the_base_file_plus_files_of_the_same_root(self):
        both = f"{NEW}/docker-compose.yml,{NEW}/docker-compose.watchdog-docker.yml"
        ok, _ = en.evaluate_containers(
            self.states(watchdog={"status": "running", "health": "healthy", "configFiles": both}), NEW)
        self.assertTrue(ok)
        for label in (f"{NEW}/docker-compose.watchdog-docker.yml,{NEW}/docker-compose.yml",
                      f"{NEW}/docker-compose.yml,{OLD}/docker-compose.watchdog-docker.yml",
                      f"{NEW}/docker-compose.yml,/tmp/extra.yml", "", None):
            ok, detail = en.evaluate_containers(
                self.states(watchdog={"status": "running", "health": "healthy", "configFiles": label}), NEW)
            self.assertFalse(ok, label)
            self.assertIn("watchdog=wrong-root", detail)

    def test_retired_containers_must_be_absent(self):
        missing = {svc: {"status": "missing"} for svc in en.RETIRED_SERVICES}
        self.assertEqual(en.evaluate_retired(missing), (True, "none present"))
        ok, detail = en.evaluate_retired(dict(missing, caddy={"status": "running", "health": ""}))
        self.assertFalse(ok)
        self.assertEqual(detail, "caddy")
        ok, detail = en.evaluate_retired({"portfolio-ui": {"status": "exited"}})
        self.assertFalse(ok)
        self.assertEqual(detail, "caddy, portfolio-ui")
        self.assertFalse(set(en.RETIRED_SERVICES) & set(en.SERVICES))

    def test_pm2_heartbeat_must_be_online_in_the_root(self):
        procs = [{"name": en.PM2_NAME, "pm2_env": {"status": "online", "pm_cwd": NEW}}]
        self.assertTrue(en.evaluate_pm2(procs, NEW)[0])
        self.assertFalse(en.evaluate_pm2(procs, OLD)[0])
        self.assertFalse(en.evaluate_pm2([], NEW)[0])
        procs[0]["pm2_env"]["status"] = "stopped"
        self.assertFalse(en.evaluate_pm2(procs, NEW)[0])

    def test_parse_inspect_handles_containers_without_a_healthcheck(self):
        caddy = en.parse_inspect('{"state":{"Status":"running","StartedAt":"t1"},"id":"c1","configFiles":"/r/docker-compose.yml"}')
        self.assertEqual(caddy, {"status": "running", "health": "", "started": "t1", "id": "c1",
                                 "configFiles": "/r/docker-compose.yml"})
        redis = en.parse_inspect('{"state":{"Status":"running","Health":{"Status":"healthy"}},"id":"r1","configFiles":""}')
        self.assertEqual(redis["health"], "healthy")

    def test_inspect_template_renders_for_every_running_container(self):
        """Runs the real template on every running container (QuantVPS has caddy without a healthcheck)."""
        if not shutil.which("docker"):
            self.skipTest("docker not installed")
        listed = subprocess.run(["docker", "ps", "-q"], capture_output=True, text=True)
        if listed.returncode != 0 or not listed.stdout.split():
            self.skipTest("no readable running containers")
        for cid in listed.stdout.split():
            result = subprocess.run(["docker", "inspect", "-f", en.INSPECT_TEMPLATE, cid], capture_output=True, text=True)
            self.assertEqual(result.returncode, 0, "template failed")
            self.assertEqual(en.parse_inspect(result.stdout)["status"], "running")

    def test_arm_must_be_false(self):
        self.assertTrue(en.evaluate_arm({"armed": False, "detail": "no_arm_record"})[0])
        self.assertFalse(en.evaluate_arm({"armed": True, "detail": "armed"})[0])
        self.assertFalse(en.evaluate_arm({"armed": None, "detail": "arm_cli exit 1"})[0])

    def test_removed_files_must_be_absent_from_the_new_root(self):
        with tempfile.TemporaryDirectory() as tmp:
            self.assertEqual(en.evaluate_removed(tmp), (True, "none present"))
            (Path(tmp) / "tests").mkdir()
            (Path(tmp) / "tests" / "test_charan_trade_intents.py").write_text("x\n")
            ok, detail = en.evaluate_removed(tmp)
            self.assertFalse(ok)
            self.assertEqual(detail, "tests/test_charan_trade_intents.py: present (removed)")
        self.assertTrue(en.evaluate_removed(OLD)[0], "the frozen old root keeps them")

    def test_diff_paths_handles_lists_and_missing_keys(self):
        self.assertEqual(en.diff_paths({"a": [1, 2]}, {"a": [1, 3], "b": 1}), ["a[1]", "b"])
        self.assertEqual(en.diff_paths([1], [1, 2]), ["$"])
        self.assertEqual(en.replace_strings(copy.deepcopy({"a": [OLD + "/x", 1]}), OLD, NEW), {"a": [NEW + "/x", 1]})

    def fake_verify(self, root: str, before):
        class FakeRunner:
            def run(self, argv, **_kwargs):
                return (0, "")

        patches = {
            "container_state": lambda _runner, _name: {},
            "arm_status": lambda _runner: {"armed": False, "detail": "no_arm_record"},
            "http_json": lambda *_args, **_kwargs: {},
            "token_header": lambda *_args: {},
            "ibkr_monitor_health_url": lambda: "http://127.0.0.1/",
            "recovery_points_at": lambda _root: (True, "stub"),
            "unit_state": lambda _runner, _unit: "active/enabled",
            "references": lambda _paths, _needle: [],
        }
        saved = {name: getattr(en, name) for name in patches}
        try:
            for name, fn in patches.items():
                setattr(en, name, fn)
            return en.verify(FakeRunner(), root, before)["checks"]
        finally:
            for name, fn in saved.items():
                setattr(en, name, fn)

    def test_no_arm_record_checks_both_paths(self):
        with tempfile.TemporaryDirectory() as tmp:
            self.assertTrue(en.evaluate_no_arm_record(tmp)[0])
            self.assertTrue(self.fake_verify(tmp, None)["no_arm_record"]["ok"])
            for rel in ("arm/ARMED", "data/nautilus/ARMED"):
                path = Path(tmp) / rel
                path.parent.mkdir(parents=True, exist_ok=True)
                path.write_text("{}\n")
                ok, detail = en.evaluate_no_arm_record(tmp)
                self.assertFalse(ok, rel)
                self.assertIn(rel, detail)
                self.assertFalse(self.fake_verify(tmp, None)["no_arm_record"]["ok"], rel)
                path.unlink()

    def test_signer_audit_digest_compared(self):
        with tempfile.TemporaryDirectory() as tmp:
            before = {"armAudit": None, "armSignerAudit": None}
            self.assertNotIn("arm_signer_audit_unchanged", self.fake_verify(tmp, None))
            self.assertTrue(self.fake_verify(tmp, before)["arm_signer_audit_unchanged"]["ok"])
            (Path(tmp) / "arm").mkdir()
            (Path(tmp) / "arm" / "arm-audit.log").write_text('{"event":"arm"}\n')
            self.assertFalse(self.fake_verify(tmp, before)["arm_signer_audit_unchanged"]["ok"])
            before["armSignerAudit"] = en.signer_audit_digest(tmp)
            self.assertTrue(self.fake_verify(tmp, before)["arm_signer_audit_unchanged"]["ok"])

    def test_arm_mark_dirs_checked(self):
        owner = (os.getuid(), os.getgid())
        with tempfile.TemporaryDirectory() as tmp, mock.patch.object(en, "ARM_MARK_OWNER", owner):
            self.assertFalse(self.fake_verify(tmp, None)["arm_mark_dirs"]["ok"])
            en.ensure_arm_mark_dirs(tmp)
            self.assertTrue(self.fake_verify(tmp, None)["arm_mark_dirs"]["ok"])


class ArmStateTests(unittest.TestCase):
    def test_state_paths_include_arm_dirs(self):
        self.assertIn(("arm", False), en.STATE_PATHS)
        self.assertIn(("arm-state", False), en.STATE_PATHS)
        for rel in ("arm/ARMED", "arm/arm-audit.log", "arm-state/node/VOID_BEFORE"):
            self.assertTrue(en.is_state(rel), rel)
        self.assertFalse(en.is_state("armory/x"))

    def test_arm_record_paths(self):
        self.assertEqual(en.ARM_RECORD_PATHS, ("arm/ARMED", "data/nautilus/ARMED"))

    def test_signer_audit_digest(self):
        with tempfile.TemporaryDirectory() as tmp:
            self.assertIsNone(en.signer_audit_digest(tmp))
            (Path(tmp) / "arm").mkdir()
            (Path(tmp) / "arm" / "arm-audit.log").write_bytes(b"line\n")
            self.assertEqual(en.signer_audit_digest(tmp), sha(b"line\n"))

    def test_consumers_include_signer(self):
        dest = "/opt/vertex-ibkr-recovery/vertex_arm_signer.py"
        self.assertEqual(en.CONSUMERS["recovery/vertex_arm_signer.py"], dest)
        self.assertIn(dest, en.REFERENCE_SCAN)

    def test_switch_creates_arm_mark_dirs_before_compose_up(self):
        plan = [argv for argv, _, _ in en.switch_plan(OLD, NEW, "/bundle", {})]
        step = plan.index([en.ARM_DIRS, NEW])
        self.assertLess(plan.index([en.MOVE, f"{OLD}/arm-state", f"{NEW}/arm-state", "optional", "strict"]), step)
        self.assertLess(step, plan.index([argv for argv in plan if "up" in argv][0]))
        self.assertEqual(en.ARM_MARK_DIRS, ("arm-state/node", "arm-state/watchdog"))
        self.assertEqual((en.ARM_MARK_OWNER, en.ARM_MARK_DIR_MODE), ((10001, 10001), 0o755))

    def assert_mark_dirs(self, root: Path, owner) -> None:
        self.assertEqual(os.lstat(root / "arm-state").st_mode & 0o777, 0o755)
        for rel in en.ARM_MARK_DIRS:
            info = os.lstat(root / rel)
            self.assertTrue(stat.S_ISDIR(info.st_mode), rel)
            self.assertEqual((info.st_uid, info.st_gid, info.st_mode & 0o7777), (*owner, 0o755), rel)

    def test_execute_creates_arm_mark_dirs(self):
        owner = (os.getuid(), os.getgid())
        with tempfile.TemporaryDirectory() as tmp, mock.patch.object(en, "ARM_MARK_OWNER", owner):
            journal = []
            en.execute(en.Runner(log=lambda _line: None), [([en.ARM_DIRS, tmp], None, True)], journal)
            self.assertEqual(journal[-1]["outcome"], "created arm-state/node, arm-state/watchdog")
            self.assert_mark_dirs(Path(tmp), owner)
            lines = []
            en.execute(en.Runner(dry_run=True, log=lines.append), [([en.ARM_DIRS, tmp], None, True)], journal)
            self.assertEqual(journal[-1]["outcome"], "dry-run")
            self.assertTrue(lines[0].startswith("DRY-RUN "))

    def test_ensure_arm_mark_dirs_fixes_mode_and_keeps_files(self):
        owner = (os.getuid(), os.getgid())
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            for rel in en.ARM_MARK_DIRS:
                (root / rel).mkdir(parents=True, mode=0o700)
            (root / "arm-state" / "node" / "VOID_BEFORE").write_text("garbage")
            self.assertEqual(en.ensure_arm_mark_dirs(tmp, owner), "kept")
            self.assert_mark_dirs(root, owner)
            self.assertEqual((root / "arm-state" / "node" / "VOID_BEFORE").read_text(), "garbage")

    def test_ensure_arm_mark_dirs_refuses_symlinks(self):
        owner = (os.getuid(), os.getgid())
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            outside = root / "outside"
            outside.mkdir(mode=0o700)
            (root / "arm-state").mkdir()
            os.symlink(outside, root / "arm-state" / "node")
            with self.assertRaises(en.ExecNodeError):
                en.ensure_arm_mark_dirs(tmp, owner)
            self.assertEqual(os.stat(outside).st_mode & 0o777, 0o700)
            (root / "arm-state" / "node").unlink()
            (root / "arm-state").rmdir()
            os.symlink(outside, root / "arm-state")
            with self.assertRaises(en.ExecNodeError):
                en.ensure_arm_mark_dirs(tmp, owner)
            self.assertEqual(list(outside.iterdir()), [])

    def test_evaluate_arm_mark_dirs(self):
        owner = (os.getuid(), os.getgid())
        self.assertTrue(en.evaluate_arm_mark_dirs(en.OLD_ROOT)[0])
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            ok, detail = en.evaluate_arm_mark_dirs(tmp, owner)
            self.assertFalse(ok)
            self.assertIn("arm-state/node FileNotFoundError", detail)
            en.ensure_arm_mark_dirs(tmp, owner)
            self.assertTrue(en.evaluate_arm_mark_dirs(tmp, owner)[0])
            os.chmod(root / "arm-state" / "watchdog", 0o775)
            ok, detail = en.evaluate_arm_mark_dirs(tmp, owner)
            self.assertFalse(ok)
            self.assertIn(f"arm-state/watchdog dir {owner[0]}:{owner[1]} 0775", detail)
            ok, detail = en.evaluate_arm_mark_dirs(tmp, (owner[0] + 1, owner[1]))
            self.assertFalse(ok)
            os.chmod(root / "arm-state" / "watchdog", 0o755)
            (root / "arm-state" / "node").rmdir()
            os.symlink(root / "arm-state" / "watchdog", root / "arm-state" / "node")
            ok, detail = en.evaluate_arm_mark_dirs(tmp, owner)
            self.assertFalse(ok)
            self.assertIn("arm-state/node not a dir", detail)



class RunLiveArmTests(unittest.TestCase):
    """run_live.py and the signed arm record. run_live needs pydantic, so its functions are lifted by AST."""

    source = (RUNTIME / "nautilus" / "run_live.py").read_text(encoding="utf-8")
    tree = __import__("ast").parse(source)

    @classmethod
    def setUpClass(cls):
        sys.path.insert(0, str(HERE / "fixtures"))
        from arm_record import ArmFixture  # noqa: PLC0415 - needs openssl; loaded only here

        cls.ArmFixture = ArmFixture
        import arm_gate  # noqa: PLC0415 - top-level module of runtime/nautilus (added by the fixture)

        cls.arm_gate = arm_gate

    def function(self, name, owner=None):
        import ast

        for node in ast.walk(self.tree):
            if isinstance(node, ast.ClassDef) and owner and node.name == owner:
                for item in node.body:
                    if isinstance(item, ast.FunctionDef) and item.name == name:
                        return item
            if owner is None and isinstance(node, ast.FunctionDef) and node.name == name:
                return node
        self.fail(f"{owner}.{name} not found")

    def lift(self, name, owner=None, **namespace):
        import ast
        import textwrap

        node = self.function(name, owner)
        code = textwrap.dedent(ast.get_source_segment(self.source, node))
        scope = {"arm_gate": self.arm_gate, "Callable": object, "time": __import__("time"), **namespace}
        exec(compile("from __future__ import annotations\n" + code, "run_live.py", "exec"), scope)
        return scope[name]

    def test_main_calls_observe_with_retries(self):
        import ast

        main = ast.unparse(self.function("main"))
        self.assertIn("observe_arm_at_start(gate)", main)
        self.assertNotIn("invalidate_stale_record", self.source)
        self.assertIn("STARTUP_VERIFY_ATTEMPTS = 3", self.source)
        observe_at_start = self.lift("observe_arm_at_start", STARTUP_VERIFY_ATTEMPTS=3,
                                     STARTUP_VERIFY_PAUSE_SECONDS=1.0)
        unchecked = self.arm_gate.DETAIL_SIGNATURE_UNCHECKED

        class FakeGate:
            def __init__(self, details):
                self.details = list(details)
                self.calls = []

            def observe(self):
                self.calls.append("observe")
                return self.status(self.details.pop(0))

            def retry_verify_now(self):
                self.calls.append("retry")

            @staticmethod
            def status(detail):
                return type("S", (), {"detail": detail})()

        sleeps = []
        gate = FakeGate([unchecked, unchecked, unchecked, "armed"])
        self.assertEqual(observe_at_start(gate, sleep=sleeps.append).detail, unchecked)
        self.assertEqual(gate.calls, ["observe", "retry", "observe", "retry", "observe"])
        self.assertEqual(sleeps, [1.0, 1.0])
        gate = FakeGate([unchecked, "armed"])
        self.assertEqual(observe_at_start(gate, sleep=sleeps.append).detail, "armed")
        gate = FakeGate(["no_arm_record"])
        self.assertEqual(observe_at_start(gate, sleep=sleeps.append).detail, "no_arm_record")
        self.assertEqual(gate.calls, ["observe"])

    def test_synthetic_stop_kill_switch_writes_node_mark(self):
        from types import SimpleNamespace

        tmp = Path(tempfile.mkdtemp())
        self.addCleanup(shutil.rmtree, tmp, True)
        fixture = self.ArmFixture(tmp, "img-1")
        fixture.arm()
        previous = self.arm_gate.current()
        self.addCleanup(self.arm_gate.configure, previous)
        self.arm_gate.configure(fixture.gate())
        activate = self.lift("activate_synthetic_stop_kill_switch", "PrototypeRunner", json=json,
                             utc_now=lambda: "2030-01-01T00:00:00Z")
        runner = SimpleNamespace(
            state=SimpleNamespace(synthetic_stops_armed=True, synthetic_stops_detail="armed"),
            kill_switch_path=fixture.kill_switch_path,
            log_event=lambda *a, **k: None,
            write_health_file=lambda **k: None,
        )
        activate(runner, "daemon failed")
        self.assertTrue(fixture.kill_switch_path.exists())
        self.assertTrue(fixture.node_void_path.exists())
        events = [json.loads(line)["event"] for line in fixture.audit_path.read_text().splitlines()]
        self.assertIn("arm_voided", events)
        fixture.kill_switch_path.unlink()
        self.assertEqual(fixture.gate().status().detail, "arm_record_voided")

    def test_daemons_start_when_close_only(self):
        import ast

        init = ast.unparse(self.function("__init__", "PrototypeRunner"))
        self.assertIn("arm_status = arm_gate.current_status()", init)
        self.assertIn("not (arm_status.armed or arm_status.close_only)", init)
        self.assertIn("self.synthetic_stop_daemon = self.build_synthetic_stop_daemon()", init)

    def test_health_ok_when_protection_enabled_and_disarmed(self):
        import ast
        from types import SimpleNamespace

        init = ast.unparse(self.function("__init__", "PrototypeRunner"))
        disarmed = init.split("not (arm_status.armed or arm_status.close_only)")[1].split("elif")[0]
        self.assertIn("self.state.synthetic_stops_required = False", disarmed)
        self.assertIn("self.state.synthetic_stops_detail = 'disarmed'", disarmed)
        self.assertIn("synthetic_stops_enabled=config.synthetic_stops.enabled", init)
        start = ast.unparse(self.function("start_synthetic_stop_thread", "PrototypeRunner"))
        self.assertNotIn("'disarmed'", start)
        arm = {"armed": False, "state": "disarmed", "detail": "no_arm_record", "close_only": False}
        build = self.lift("build_health_payload", kill_switch_active=lambda _path: False,
                          arm_health_block=lambda: dict(arm))
        backend = SimpleNamespace(ok=True, as_dict=lambda: {"ok": True})

        def state(**stops):
            fields = {"synthetic_stops_enabled": True, "synthetic_stops_required": False,
                      "synthetic_stops_armed": False, "synthetic_stops_detail": "disarmed", **stops}
            return SimpleNamespace(service="nautilus-trader", trading_mode="paper", safe_mode=True,
                                   ibkr_required=False, redis=backend, postgres=backend, ibkr=backend,
                                   started_at="t", last_heartbeat_at="t", **fields)

        payload, code = build(state(), "/nonexistent")
        self.assertEqual((payload["status"], code), ("ok", 200))
        self.assertEqual(payload["synthetic_stops"],
                         {"enabled": True, "required": False, "armed": False, "detail": "disarmed"})
        self.assertEqual(payload["arm"], arm)
        # Armed with protection required but not running is still degraded.
        payload, code = build(state(synthetic_stops_required=True, synthetic_stops_detail="starting"), "/x")
        self.assertEqual((payload["status"], code), ("degraded", 503))
        block = ast.unparse(self.function("arm_health_block"))
        self.assertIn("arm_gate.current_observe()", block)
        heartbeat = ast.unparse(self.function("record_arm_state", "PrototypeRunner"))
        self.assertIn("'expires_at'", heartbeat)
        self.assertIn("'close_only'", heartbeat)


class RigScriptTests(unittest.TestCase):
    """scripts/nautilus-arm.sh with stub ssh and omp-approve that record their argv."""

    SCRIPT = RUNTIME / "scripts" / "nautilus-arm.sh"
    REASON = """weekly arm "quoted" and 'single' $HOME; spaces"""

    def setUp(self):
        self.tmp = Path(tempfile.mkdtemp())
        self.addCleanup(shutil.rmtree, self.tmp, True)
        self.log = self.tmp / "log"
        bin_dir = self.tmp / "bin"
        bin_dir.mkdir()
        (bin_dir / "ssh").write_text(
            "#!/bin/sh\n"
            'python3 -c \'import json, os, sys; open(os.environ["STUB_LOG"], "a").write(json.dumps(sys.argv[1:]) + "\\n")\' "$@"\n'
            'case "$2" in\n'
            '  *vertex_arm_signer.py*) exit "${SIGNER_EXIT:-0}" ;;\n'
            '  *"arm_cli status"*) printf \'{"image_version":"img+0123"}\\n\' ;;\n'
            "esac\n"
        )
        (bin_dir / "omp-approve").write_text(
            "#!/bin/sh\n" 'python3 -c \'import json, os, sys; open(os.environ["STUB_LOG"], "a").write(json.dumps(sys.argv[1:]) + "\\n")\' "$@"\n'
        )
        for name in ("ssh", "omp-approve"):
            (bin_dir / name).chmod(0o755)
        self.env = {"PATH": f"{bin_dir}:{os.environ['PATH']}", "STUB_LOG": str(self.log), "HOME": str(self.tmp)}

    def run_script(self, *args, **env):
        return subprocess.run(["bash", str(self.SCRIPT), *args], env={**self.env, **env},
                              capture_output=True, text=True, timeout=30, check=False)

    def calls(self):
        if not self.log.exists():
            return []
        return [json.loads(line) for line in self.log.read_text().splitlines()]

    @staticmethod
    def shell_words(text):
        out = subprocess.run(["bash", "-c", 'eval "set -- $1"; printf "%s\\0" "$@"', "_", text],
                             capture_output=True, text=True, check=True).stdout
        return out.split("\0")[:-1]

    def test_arm_runs_the_signer_only_through_omp_approve(self):
        result = self.run_script("arm", "--reason", self.REASON)
        self.assertEqual(result.returncode, 0, result.stderr)
        calls = self.calls()
        approve = [c for c in self.calls() if c and c[0] == "--reason"][0]
        self.assertIn("The arm lasts 7 days.", approve[1])
        self.assertIn(f"Reason: {self.REASON}", approve[1])
        exact = approve[-1]
        ssh_words = self.shell_words(exact)
        self.assertEqual(ssh_words[:2], ["ssh", "quantvps"])
        signer = self.shell_words(ssh_words[2])
        self.assertEqual(signer, ["/usr/bin/python3", "-I", "-W", "ignore",
                                  "/opt/vertex-ibkr-recovery/vertex_arm_signer.py", "arm", "--by", "owner-cli",
                                  "--reason", self.REASON, "--confirm-image-version", "img+0123", "--json"])
        self.assertTrue(calls)
        self.assertFalse([c for c in self.calls() if len(c) > 1 and "vertex_arm_signer.py" in c[1]])

    def test_arm_refused_without_omp_approve(self):
        os.remove(self.tmp / "bin" / "omp-approve")
        result = self.run_script("arm", "--reason", self.REASON, NAUTILUS_ARM_OMP_APPROVE="no-such-approve")
        self.assertEqual(result.returncode, 2)
        self.assertFalse([c for c in self.calls() if len(c) > 1 and "vertex_arm_signer.py" in c[1]])

    def test_disarm_runs_the_signer(self):
        result = self.run_script("disarm", "--reason", self.REASON)
        self.assertEqual(result.returncode, 0, result.stderr)
        calls = self.calls()
        self.assertEqual(len(calls), 1)
        signer = self.shell_words(calls[0][1])
        self.assertEqual(signer[5:], ["disarm", "--by", "owner-cli", "--reason", self.REASON, "--json"])
        self.run_script("disarm")
        self.assertIn("Disarmed from the rig command line", self.shell_words(self.calls()[-1][1]))

    def test_disarm_falls_back_to_the_node(self):
        result = self.run_script("disarm", "--reason", self.REASON, SIGNER_EXIT="3")
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn("disarming inside the node instead", result.stderr)
        fallback = self.calls()[-1][1]
        self.assertIn("python -m nautilus.arm_cli disarm", fallback)
        words = self.shell_words(fallback.split("nautilus.arm_cli", 1)[1])
        self.assertEqual(words, ["disarm", "--by", "owner-cli", "--reason", self.REASON, "--json"])
        source = self.SCRIPT.read_text()
        self.assertNotIn("HOST_AUDIT", source)
        self.assertNotIn("data/nautilus/ARMED", source)


class HostConfigTests(unittest.TestCase):
    """Host values come from the host-local /etc/vertex/hosts.env, never from the committed tree."""

    def setUp(self):
        self.tmp = Path(tempfile.mkdtemp())
        self.addCleanup(shutil.rmtree, self.tmp)
        self.path = str(self.tmp / "hosts.env")

    def write(self, text):
        Path(self.path).write_text(text)

    def test_monitor_url_uses_the_configured_tailnet_ipv4(self):
        self.write("# host config\nVERTEX_TAILNET_HOST=quant-vps-host.example-tailnet.ts.net\n"
                   "VERTEX_TAILNET_IPV4=100.64.0.1\nVERTEX_TAILNET_IPV4=100.64.0.10\n")
        self.assertEqual(en.ibkr_monitor_health_url(self.path), "http://100.64.0.10:3461/api/health")

    def test_missing_or_malformed_config_refuses(self):
        for text in (None, "", "VERTEX_TAILNET_IPV4=\n", "VERTEX_TAILNET_IPV4=10.0.0.5\n",
                     "VERTEX_TAILNET_IPV4=100.64.0.10/evil\n", "VERTEX_TAILNET_IPV4=100.64.0.1000\n",
                     "VERTEX_TAILNET_IPV4=100.128.0.1\n", "VERTEX_TAILNET_IPV4=100.\u0664.0.1\n", "OTHER=100.64.0.10\n"):
            if text is not None:
                self.write(text)
            with self.assertRaises(en.ExecNodeError) as caught:
                en.ibkr_monitor_health_url(self.path)
            self.assertEqual(str(caught.exception), f"VERTEX_TAILNET_IPV4 missing or malformed in {self.path}")

    def test_committed_tool_names_no_tailnet_address(self):
        source = (HERE / "exec_node.py").read_text()
        self.assertNotRegex(source, r"\b100\.\d+\.\d+\.\d+\b|fd7a:|\.ts\.net\b")


class SwitchWindowTest(unittest.TestCase):
    def test_blocks_weekdays_from_0700_to_1900_new_york_time(self):
        utc = _dt.timezone.utc
        for moment, blocked in (
            (_dt.datetime(2026, 12, 1, 11, 59, tzinfo=utc), False),  # Tue 06:59 EST
            (_dt.datetime(2026, 12, 1, 12, 0, tzinfo=utc), True),  # Tue 07:00 EST
            (_dt.datetime(2026, 12, 1, 23, 59, tzinfo=utc), True),  # Tue 18:59 EST
            (_dt.datetime(2026, 12, 2, 0, 0, tzinfo=utc), False),  # Tue 19:00 EST
            (_dt.datetime(2026, 7, 1, 11, 0, tzinfo=utc), True),  # Wed 07:00 EDT
            (_dt.datetime(2026, 12, 5, 15, 0, tzinfo=utc), False),  # Saturday
        ):
            self.assertEqual(bool(en.switch_window_problems(moment)), blocked, moment)

    def test_switch_stops_in_the_window_before_any_command(self):
        runner = mock.Mock()
        gate = {"ok": True, "problems": [], "recreate": [], "kept": []}
        args = argparse.Namespace(old_root="/old", new_root="/new", dry_run=False)
        with mock.patch.object(en, "switch_preflight", return_value=[]), mock.patch.object(
            en, "run_gate", return_value=gate
        ), mock.patch.object(en, "switch_window_problems", return_value=["engine restart block"]), mock.patch(
            "builtins.print"
        ):
            with self.assertRaisesRegex(en.ExecNodeError, "engine restart block"):
                en.cmd_switch(args, runner)
        self.assertEqual(runner.mock_calls, [])


class HttpJsonRedirectTest(unittest.TestCase):
    def test_refuses_redirect_so_the_bearer_token_never_reaches_another_location(self):
        import http.server
        import threading
        import urllib.error

        seen = []

        class Handler(http.server.BaseHTTPRequestHandler):
            def do_GET(self):  # noqa: N802
                seen.append((self.path, self.headers.get("Authorization")))
                if self.path.startswith("/health/"):
                    self.send_response(int(self.path.rsplit("/", 1)[1]))
                    self.send_header("Location", "/elsewhere")
                    self.end_headers()
                else:
                    self.send_response(200)
                    self.end_headers()
                    self.wfile.write(b"{}")

            def log_message(self, *args):
                pass

        server = http.server.HTTPServer(("127.0.0.1", 0), Handler)
        threading.Thread(target=server.serve_forever, daemon=True).start()
        codes = (301, 302, 303, 307, 308)
        try:
            url = f"http://127.0.0.1:{server.server_address[1]}"
            for code in codes:
                with self.subTest(code=code):
                    with self.assertRaises(urllib.error.HTTPError) as raised:
                        en.http_json(f"{url}/health/{code}", {"Authorization": "Bearer test-only"}, timeout=5)
                    self.assertEqual(raised.exception.code, code)
                    raised.exception.close()
            self.assertEqual(en.http_json(url + "/ok"), {})
        finally:
            server.shutdown()
            server.server_close()
        expected = [(f"/health/{code}", "Bearer test-only") for code in codes] + [("/ok", None)]
        self.assertEqual(seen, expected)


if __name__ == "__main__":
    unittest.main(verbosity=1)
