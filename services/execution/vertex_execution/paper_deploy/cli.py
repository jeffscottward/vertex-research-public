"""CLI entrypoint for the Nautilus-only forward paper runner.

Usage:
    python -m vertex_execution.paper_deploy validate --scenario <path> [--snapshot <path>]
    python -m vertex_execution.paper_deploy run --scenario <path> --snapshot <path> \\
        --quotes <path> --checkpoint <sqlite3> [--ledger simulated-paper|nautilus-sandbox] [--resume]
    python -m vertex_execution.paper_deploy status --checkpoint <sqlite3>

Exit codes:
    0: success
    1: runtime or broker-guard error
    2: validation, usage, or checkpoint mismatch error
"""
from __future__ import annotations

import argparse
import json
from pathlib import Path
import sys
from typing import TextIO

from .broker_guard import BrokerClientForbiddenError, assert_no_broker_modules_loaded
from .checkpoint import CheckpointError, PaperLedgerStore
from .forward_runner import ForwardPaperRunner, QuoteLoadError, load_market_snapshots
from .nautilus_ledger import NautilusLedgerMismatchError, NautilusSandboxUnavailable
from .scenario import ScenarioError, load_scenario_from_file
from .snapshot import SnapshotError, load_snapshot_from_file
from .spx_0dte_variants import (
    Spx0dteError,
    Spx0dteLedgerStore,
    default_approved_variants,
    load_sessions_from_cache_db,
    load_spx_0dte_suite_config,
    run_parallel_optimization_loop,
    run_parallel_variants,
)


def _build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        prog="python -m vertex_execution.paper_deploy",
        description="Broker-free Nautilus-only forward paper trading runner (read-only snapshots & quotes).",
    )
    sub = parser.add_subparsers(dest="command", required=True)

    p_val = sub.add_parser("validate", help="Validate a scenario config and optional account snapshot.")
    p_val.add_argument("--scenario", required=True, help="Path to scenario YAML or TOML file.")
    p_val.add_argument("--snapshot", required=False, help="Optional path to read-only account snapshot.")

    p_run = sub.add_parser("run", help="Run forward paper steps and persist SQLite checkpoints.")
    p_run.add_argument("--scenario", required=True, help="Path to scenario YAML or TOML file.")
    p_run.add_argument("--snapshot", required=True, help="Path to read-only account snapshot.")
    p_run.add_argument("--quotes", required=True, help="Path to read-only market quote steps.")
    p_run.add_argument("--checkpoint", required=True, help="Path to SQLite checkpoint database.")
    p_run.add_argument(
        "--ledger",
        choices=("simulated-paper", "nautilus-sandbox"),
        default="simulated-paper",
        help="Offline ledger backend (default: simulated-paper).",
    )
    p_run.add_argument(
        "--resume",
        action="store_true",
        help="Resume an existing SQLite checkpoint instead of starting a new run.",
    )

    p_status = sub.add_parser("status", help="Inspect latest checkpoint metadata, open positions, and daily MTM.")
    p_status.add_argument("--checkpoint", required=True, help="Path to SQLite checkpoint database.")

    p_spx = sub.add_parser("spx0dte", help="Broker-free SPX 0DTE parallel paper variants and optimization loop.")
    spx_sub = p_spx.add_subparsers(dest="spx_command", required=True)

    p_spx_val = spx_sub.add_parser("validate", help="Validate an SPX 0DTE YAML variant suite config.")
    p_spx_val.add_argument("--config", required=True, help="Path to SPX 0DTE YAML suite config.")

    p_spx_run = spx_sub.add_parser("run", help="Run SPX 0DTE paper variants in parallel (and optional optimization loop).")
    p_spx_run.add_argument("--config", required=False, help="Optional YAML suite config (defaults to approved 3 variants).")
    p_spx_run.add_argument("--cache-db", required=True, help="Path to read-only SPX 0DTE SQLite cache database.")
    p_spx_run.add_argument("--checkpoint-dir", required=True, help="Directory for per-variant SQLite checkpoints.")
    p_spx_run.add_argument("--nlv", type=float, default=None, help="Starting paper NLV in USD (overrides config; default: 100000).")
    p_spx_run.add_argument("--cost-mult", type=float, default=None, help="Friction multiplier (overrides config; default: 1.0).")
    p_spx_run.add_argument("--start-day", default="2026-06-18", help="Start session YYYY-MM-DD.")
    p_spx_run.add_argument("--end-day", default="2026-12-18", help="End session YYYY-MM-DD.")
    p_spx_run.add_argument("--optimize", action="store_true", help="Run 3-round sealed-holdout parallel optimization loop.")

    p_spx_status = spx_sub.add_parser("status", help="Inspect a saved SPX 0DTE SQLite checkpoint.")
    p_spx_status.add_argument("--checkpoint", required=True, help="Path to SPX 0DTE SQLite checkpoint.")
    return parser


def _cmd_validate(args: argparse.Namespace, stdout: TextIO) -> int:
    scenario = load_scenario_from_file(args.scenario)
    payload: dict[str, object] = {
        "valid": True,
        "scenario": scenario.name,
        "sleeves": [
            {
                "requestId": s.request_id,
                "symbol": s.symbol,
                "structure": s.structure,
                "dte": [s.dte_min, s.dte_target, s.dte_max],
                "triggerSpot": str(s.bounce_entry.trigger_spot),
                "direction": s.bounce_entry.direction,
            }
            for s in scenario.sleeves
        ],
    }
    if args.snapshot:
        seed = load_snapshot_from_file(args.snapshot)
        payload["snapshot"] = {
            "accountMasked": seed.account_masked,
            "nlv": str(seed.nlv),
            "cash": str(seed.cash),
            "positionsCount": len(seed.positions),
            "snapshotSha256": seed.snapshot_sha256,
        }
    stdout.write(json.dumps(payload, indent=2) + "\n")
    return 0


def _cmd_run(args: argparse.Namespace, stdout: TextIO, stderr: TextIO) -> int:
    scenario = load_scenario_from_file(args.scenario)
    seed = load_snapshot_from_file(args.snapshot)
    snapshots = load_market_snapshots(args.quotes)
    db_path = Path(args.checkpoint)

    if args.resume:
        if not db_path.is_file():
            stderr.write(f"error: --resume requires an existing checkpoint at {db_path}\n")
            return 2
    else:
        if db_path.exists():
            stderr.write(
                f"error: checkpoint {db_path} already exists; pass --resume to continue or pick a new path\n"
            )
            return 2

    existed_before = db_path.exists()
    try:
        with PaperLedgerStore(db_path) as store:
            if args.resume:
                runner = ForwardPaperRunner.resume(
                    scenario=scenario,
                    store=store,
                    seed=seed,
                    ledger_backend=args.ledger,
                )
            else:
                runner = ForwardPaperRunner(
                    scenario=scenario,
                    seed=seed,
                    store=store,
                    ledger_backend=args.ledger,
                )
            summaries = runner.run_feed(snapshots)
            loaded = store.load_state()
    except Exception:
        if not existed_before:
            for suffix in ("", "-wal", "-shm"):
                candidate = Path(f"{db_path}{suffix}")
                try:
                    if candidate.exists():
                        candidate.unlink()
                except OSError:
                    pass
        raise
    opened = sum(1 for s in summaries for r in s.open_results if r.outcome == "opened")
    closed = sum(1 for s in summaries for r in s.exit_results if r.outcome == "closed")
    expired = sum(1 for s in summaries for r in s.exit_results if r.outcome == "expired")
    refused = sum(
        1 for s in summaries for r in (*s.open_results, *s.exit_results) if r.outcome == "refused"
    )
    alerts = sum(1 for s in summaries for r in s.exit_results if r.outcome == "alert")
    latest = summaries[-1].mtm if summaries else (loaded.daily_mtm[-1] if loaded.daily_mtm else None)

    out = {
        "runId": loaded.run_id,
        "scenario": scenario.name,
        "ledgerBackend": args.ledger,
        "steps": len(summaries),
        "opened": opened,
        "closed": closed,
        "expired": expired,
        "refused": refused,
        "alerts": alerts,
        "openPositions": len(loaded.open_positions),
        "combinedNlv": str(seed.nlv) if latest is None else str(latest.combined_nlv),
        "combinedPnl": "0" if latest is None else str(latest.combined_pnl),
        "drawdownUsd": "0" if latest is None else str(latest.drawdown_usd),
        "drawdownPct": "0" if latest is None else str(latest.drawdown_pct),
        "stateHash": loaded.state_hash,
    }
    stdout.write(json.dumps(out, indent=2) + "\n")
    return 0


def _cmd_status(args: argparse.Namespace, stdout: TextIO, stderr: TextIO) -> int:
    db_path = Path(args.checkpoint)
    if not db_path.is_file():
        stderr.write(f"error: checkpoint does not exist at {db_path}\n")
        return 2
    with PaperLedgerStore(db_path) as store:
        loaded = store.load_state()
    out = {
        "runId": loaded.run_id,
        "scenario": loaded.scenario_name,
        "venueId": loaded.venue_id,
        "ledgerBackend": loaded.ledger_backend,
        "snapshotSha256": loaded.snapshot_sha256,
        "lastStepSeq": loaded.last_step_seq,
        "openPositions": [p.to_json() for p in loaded.open_positions],
        "dailyMtm": [row.to_dict() for row in loaded.daily_mtm],
        "stateHash": loaded.state_hash,
    }
    stdout.write(json.dumps(out, indent=2) + "\n")
    return 0


def _cmd_spx0dte(args: argparse.Namespace, stdout: TextIO, stderr: TextIO) -> int:
    if args.spx_command == "validate":
        suite = load_spx_0dte_suite_config(args.config)
        stdout.write(
            json.dumps(
                {
                    "valid": True,
                    "name": suite.name,
                    "startingNlv": suite.starting_nlv,
                    "costMult": suite.cost_mult,
                    "variants": [v.to_dict() for v in suite.variants],
                },
                indent=2,
            )
            + "\n"
        )
        return 0
    if args.spx_command == "status":
        db_path = Path(args.checkpoint)
        if not db_path.is_file():
            stderr.write(f"error: checkpoint does not exist at {db_path}\n")
            return 2
        with Spx0dteLedgerStore(db_path) as store:
            stdout.write(json.dumps(store.load_summary(), indent=2) + "\n")
        return 0
    if args.spx_command == "run":
        if args.config:
            suite = load_spx_0dte_suite_config(args.config)
            variants = suite.variants
            nlv = args.nlv if args.nlv is not None else suite.starting_nlv
            cost_mult = args.cost_mult if args.cost_mult is not None else suite.cost_mult
        else:
            variants = default_approved_variants()
            nlv = args.nlv if args.nlv is not None else 100_000.0
            cost_mult = args.cost_mult if args.cost_mult is not None else 1.0
        sessions = load_sessions_from_cache_db(
            args.cache_db,
            start_day=args.start_day,
            end_day=args.end_day,
        )
        if args.optimize:
            report = run_parallel_optimization_loop(
                sessions,
                starting_nlv=nlv,
                checkpoint_dir=args.checkpoint_dir,
            )
            stdout.write(json.dumps(report.to_dict(), indent=2) + "\n")
            return 0
        runs = run_parallel_variants(
            variants,
            sessions,
            starting_nlv=nlv,
            cost_mult=cost_mult,
            checkpoint_dir=args.checkpoint_dir,
        )
        stdout.write(
            json.dumps(
                {
                    "sessionsLoaded": len(sessions),
                    "startingNlv": nlv,
                    "costMult": cost_mult,
                    "runs": [r.to_summary_dict() for r in runs],
                },
                indent=2,
            )
            + "\n"
        )
        return 0
    stderr.write(f"error: unknown spx0dte command {args.spx_command!r}\n")
    return 2


def main(
    argv: list[str] | None = None,
    *,
    stdout: TextIO | None = None,
    stderr: TextIO | None = None,
) -> int:
    out = sys.stdout if stdout is None else stdout
    err = sys.stderr if stderr is None else stderr
    try:
        assert_no_broker_modules_loaded()
        parser = _build_parser()
        args = parser.parse_args(argv)
        if args.command == "validate":
            return _cmd_validate(args, out)
        if args.command == "run":
            return _cmd_run(args, out, err)
        if args.command == "status":
            return _cmd_status(args, out, err)
        if args.command == "spx0dte":
            return _cmd_spx0dte(args, out, err)
        err.write(f"error: unknown command {args.command!r}\n")
        return 2
    except (ScenarioError, SnapshotError, QuoteLoadError, CheckpointError, Spx0dteError, ValueError) as error:
        err.write(f"error: {error}\n")
        return 2
    except (BrokerClientForbiddenError, NautilusSandboxUnavailable, NautilusLedgerMismatchError) as error:
        err.write(f"error: {error}\n")
        return 1
    except SystemExit as exc:
        return int(exc.code) if isinstance(exc.code, int) else 2
