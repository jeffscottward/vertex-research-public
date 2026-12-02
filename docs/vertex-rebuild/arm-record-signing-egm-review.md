# Goldfish review resolution: `pr3-arm-record-design.md` (version 2)

Mode: EGM resolve, Auto accept. Inputs: the 8 reports in this folder (CodeDetails, Design, Comprehension, Inventive, Readiness, Structural, Style, ZoomOut) and the 8 author decisions given for the choice points. Version 2 is a full rewrite of the design. Section numbers below are version 2 numbers. Old to new: Design 3.x becomes 3.2-3.19, Risks is section 4, Deviations is section 5, Decided questions is section 6, Per-file list is section 7 (matrix 7.1), Test plan is section 8, Host step is section 9, Follow-up cards is section 10.

## Counts

| Result | Count |
| --- | --- |
| PROPOSE FIX applied in full | 131 |
| PROPOSE FIX applied in part (the remainder is CONTEST or DECLINE, below) | 3 (DC-6, IC-1, IC-5) |
| CONTEST | 1 (part of DC-6) |
| DECLINE | 1 in full (IC-4) + 2 in part (IC-1, IC-5) |
| Total findings | 135 |

## CodeDetails (17)

| ID | Result | Note |
| --- | --- | --- |
| F1 | PROPOSE FIX applied | Signer audit is `arm-audit.log`; fixture is `exec-node/fixtures/arm_record.py` (test support for json-data); `nautilus-arm.sh` allowlist entry deleted; no allowlist entry added (7.1, 7.3) |
| F2 | PROPOSE FIX applied | `Paths.key_owner_uid` (0 on the host, `os.getuid()` in tests) |
| F3 | PROPOSE FIX applied | Order-policy assertion edits listed line by line (7.3) |
| F4 | PROPOSE FIX applied | `PlanTests` forbidden list changed (7.3) |
| F5 | PROPOSE FIX applied | `ArmStateTests` and `VerifyLogicTests` added to the runner and commands |
| F6 | PROPOSE FIX applied | Signer waits until t is after every mark and the current record's `issued_at`; same-second test |
| F7 | PROPOSE FIX applied | Disarm deadline 10 s, no lock wait, readback only with 7 s left; risk rows fixed |
| F8 | PROPOSE FIX applied | Safety scan defined on the real API (`openssl` parameter, `DOCKER` constant) |
| F9 | PROPOSE FIX applied | Detail renamed `arm_signature_unchecked`; both status-language tests in the commands; no allowlist entry |
| F10 | PROPOSE FIX applied | `docs/exec-safe-restart.md`, systemd unit, README lines 15/17/19/63 added with text |
| F11 | PROPOSE FIX applied | Host-step precondition checks `openssl`, uid 10001 and `/tmp` in the image; stop rule |
| F12 | PROPOSE FIX applied | `ArmRaceTest` deleted with reason |
| F13 | PROPOSE FIX applied | The 5 s rule is gone (Z2); one 2 s skew rule |
| F14 | PROPOSE FIX applied | e2e fake reports `arm_record_voided` after disarm |
| F15 | PROPOSE FIX applied | `verify` runs without a before-snapshot, before the disarm checks |
| F16 | PROPOSE FIX applied | `PrototypeRunner.__init__` now changes (starts daemons when armed or close-only) and is listed |
| F17 | PROPOSE FIX applied | `sys.dont_write_bytecode = True` in the test and fixture |

## Design (11)

| ID | Result | Note |
| --- | --- | --- |
| DC-1 | PROPOSE FIX applied | Frozen protection modules in 7.1; new 3.6 "Effect on protective orders" |
| DC-2 | PROPOSE FIX applied | Option (a), author decision 1: expiry blocks only risk-adding orders; `close_only`; tests |
| DC-3 | PROPOSE FIX applied | Daemons start when close-only; `degraded` health when protection is enabled but disarmed; 3 start attempts |
| DC-4 | PROPOSE FIX applied | Write `ARMED` first, then raise the host mark; exit 3 after the write documented; heartbeat `observe()` warms the cache |
| DC-5 | PROPOSE FIX applied | Stated that mark and verify faults block protection, with `degraded` health and a corrupted-watchdog-mark test |
| DC-6 | PROPOSE FIX applied in part | Probe budget corrected to 2 s; verify timeout 1 s; `openssl` outside the lock; node mark lock 0.5 s. CONTEST: `require_armed` keeps `observe()` (see below) |
| DC-7 | PROPOSE FIX applied | 3.1 Alternatives considered |
| DC-8 | PROPOSE FIX applied | Same as F6 |
| DC-9 | PROPOSE FIX applied | The gate passes the key bytes it read to `openssl` through the temp directory |
| DC-10 | PROPOSE FIX applied | "Writes no persistent state"; host-step `/tmp` check |
| DC-11 | PROPOSE FIX applied | Compose comment and dialog text say what passes after expiry |

## Comprehension (24)

| ID | Result | Note |
| --- | --- | --- |
| C-01 | PROPOSE FIX applied | Goal qualified "once any observer has seen it"; 1.2 not-addressed list |
| C-02 | PROPOSE FIX applied | Disarm timing budget and readback rule stated |
| C-03 | PROPOSE FIX applied | One 2 s skew; new refusal `void_mark_ahead` with its own hint; disarm repairs marks more than 2 s ahead |
| C-04 | PROPOSE FIX applied | Exit 2 redefined; post-write kill-switch step removed (Z10) |
| C-05 | PROPOSE FIX applied | Watchdog lock row; signer chowns locks it creates; host step creates lock files; test |
| C-06 | PROPOSE FIX applied | One shared module with byte-equal copies (Z4) |
| C-07 | PROPOSE FIX applied | 3.19 field-rules table; payload rules equal the CLI rules |
| C-08 | PROPOSE FIX applied | Signer audit, node audit and progress log named in Terms and the host step |
| C-09 | PROPOSE FIX applied | 2.3 concept A-H table |
| C-10 | PROPOSE FIX applied | "Rig" in Terms |
| C-11 | PROPOSE FIX applied | `omp-approve` defined; current Approve text quoted |
| C-12 | PROPOSE FIX applied | PR 4, Caddy, Mission control, web deploy and in-flight check glossed or given as commands |
| C-13 | PROPOSE FIX applied | "Badge" in Terms |
| C-14 | PROPOSE FIX applied | `armExpired` removed (Z5), so the question no longer arises |
| C-15 | PROPOSE FIX applied | Reason for `openssl` over `cryptography` in 3.1 |
| C-16 | PROPOSE FIX applied | All writers write t (Z2); difference removed |
| C-17 | PROPOSE FIX applied | `observe()` has its own "in all cases" step |
| C-18 | PROPOSE FIX applied | "Fail ... (exit 3)" |
| C-19 | PROPOSE FIX applied | Total argv lengths given (13 and 11) |
| C-20 | PROPOSE FIX applied | 3.18 error map covers every code |
| C-21 | PROPOSE FIX applied | `exec_node.py verify` in Terms |
| C-22 | PROPOSE FIX applied | Owned overlay and digest groups in Terms |
| C-23 | PROPOSE FIX applied | `VERTEX_QUANT_HOST_ROOT` = R; `NAUTILUS_IMAGE_VERSION` given in the build command |
| C-24 | PROPOSE FIX applied | Clause dropped from deviation 4 |

## Inventive (7)

| ID | Result | Note |
| --- | --- | --- |
| IC-1 | PROPOSE FIX applied in part | 1 s timeout, 10 s back-off for a fault, `observe()` returns its own evaluation, 5 s claim fixed. DECLINE: background verifier thread (author decision 5) |
| IC-2 | PROPOSE FIX applied | Disarm raises the host mark first, takes no signer lock, own deadline; concurrency test |
| IC-3 | PROPOSE FIX applied | Node voids any record that decodes, without the signature or expiry checks |
| IC-4 | DECLINE | Host path unit adds a root unit and a signer command; kept as a follow-up candidate (section 10); residual window documented |
| IC-5 | PROPOSE FIX applied in part | Segmentation applied as author decision 1. DECLINE: alert and portal renew in this PR (author decision 7) |
| IC-6 | PROPOSE FIX applied | 3.1 Alternatives considered |
| IC-7 | PROPOSE FIX applied | Shared `arm_record_common.py` (with Z4) |

## Readiness (22)

| ID | Result | Note |
| --- | --- | --- |
| IR-1 | PROPOSE FIX applied | Author decision 2: derived paths, fail closed; market-watch-bot card before the host step (7.1, 9, 10); docs lines; test |
| IR-2 | PROPOSE FIX applied | Same as F3 |
| IR-3 | PROPOSE FIX applied | Write failures by mock; suite passes as root and as a normal user |
| IR-4 | PROPOSE FIX applied | Same as F5 |
| IR-5 | PROPOSE FIX applied | Guard edit and switch/verify tests |
| IR-6 | PROPOSE FIX applied | Fixture defaults, `raw_payload`, scope and key generation per class |
| IR-7 | PROPOSE FIX applied | Same as F8 |
| IR-8 | PROPOSE FIX applied | `Context`, lock constants, `now` on mark writes, docker exception rule |
| IR-9 | PROPOSE FIX applied | Disarm raises the host mark before any wait; test within the bridge timeout |
| IR-10 | PROPOSE FIX applied | Same as F9 |
| IR-11 | PROPOSE FIX applied | Files added; choice made: signer added to `CONSUMERS` and `REFERENCE_SCAN` |
| IR-12 | PROPOSE FIX applied | Deployer change stated; follow-up card before the host step; README Deploy section |
| IR-13 | PROPOSE FIX applied | 7.2 phases with commands |
| IR-14 | PROPOSE FIX applied | `RunLiveArmTests` and `RigScriptTests` |
| IR-15 | PROPOSE FIX applied | 1 s timeout; health test under 1.5 s; risk row |
| IR-16 | PROPOSE FIX applied | `ArmRaceTest` deleted; line 108 assertion changed |
| IR-17 | PROPOSE FIX applied | Progress log named |
| IR-18 | PROPOSE FIX applied | Exact build command; tag stays `phase01` |
| IR-19 | PROPOSE FIX applied | Repository file -> R destination pairs |
| IR-20 | PROPOSE FIX applied | No new `write_failed` text; the existing one stays for an old bridge |
| IR-21 | PROPOSE FIX applied | Legacy fallback test |
| IR-22 | PROPOSE FIX applied | Open questions decided (section 6) |

## Structural (19)

| ID | Result | Note |
| --- | --- | --- |
| S1 | PROPOSE FIX applied | 3.1 Alternatives considered |
| S2 | PROPOSE FIX applied | Risks, deviations and decided questions are sections 4-6, before the per-file list |
| S3 | PROPOSE FIX applied | 1.1 Problem, 1.3 Goals, 1.4 Non-goals |
| S4 | PROPOSE FIX applied | 3.0 Overview with trust boundary, flows, invariant |
| S5 | PROPOSE FIX applied | Every path uses the `exec-node/` prefix |
| S6 | PROPOSE FIX applied | Cross-reference points to the restart probe section |
| S7 | PROPOSE FIX applied | Exit 2 wording; init-key step 4; one row per code |
| S8 | PROPOSE FIX applied | 3.18 single error map |
| S9 | PROPOSE FIX applied | Signatures and bodies moved to 7.3 |
| S10 | PROPOSE FIX applied | Section 3 grouped by component |
| S11 | PROPOSE FIX applied | "No change" sections folded into 7.1 |
| S12 | PROPOSE FIX applied | `## 0 Terms` with the missing terms |
| S13 | PROPOSE FIX applied | 2.1 owner decisions, 2.4 measured facts |
| S14 | PROPOSE FIX applied | Fence tags; stub bodies |
| S15 | PROPOSE FIX applied | One name per function; `tuple[...]` notation |
| S16 | PROPOSE FIX applied | Short headings, synopsis in the body |
| S17 | PROPOSE FIX applied | "—" for not applicable |
| S18 | PROPOSE FIX applied | Input path base stated; one name for fixed input 6 |
| S19 | PROPOSE FIX applied | 1.5 Success criteria |

## Style (21)

| ID | Result | Note |
| --- | --- | --- |
| S-01 | PROPOSE FIX applied | Safety reason restated with the repair case |
| S-02 | PROPOSE FIX applied | Output wording; test renamed `test_output_never_contains_key_or_record_bytes` |
| S-03 | PROPOSE FIX applied | Root needed because of `not_root`; "as today" dropped |
| S-04 | PROPOSE FIX applied | "Host-side stop" paragraph added to `recovery/README.md` |
| S-05 | PROPOSE FIX applied | NTP precondition in the host step |
| S-06 | PROPOSE FIX applied | Progress log named |
| S-07 | PROPOSE FIX applied | Seven service names listed |
| S-08 | PROPOSE FIX applied | Goal says what "easy" means |
| S-09 | PROPOSE FIX applied | Measured facts dated with source |
| S-10 | PROPOSE FIX applied | "One line of ASCII JSON" |
| S-11 | PROPOSE FIX applied | Second evaluation removed |
| S-12 | PROPOSE FIX applied | "Small" removed; one shared module |
| S-13 | PROPOSE FIX applied | Hint text fixed |
| S-14 | PROPOSE FIX applied | Status-language commands named; no allowlist entries |
| S-15 | PROPOSE FIX applied | Wording rule restated |
| S-16 | PROPOSE FIX applied | CI claim restated as expected and checked |
| S-17 | PROPOSE FIX applied | Root assert removed; write failures by mock |
| S-18 | PROPOSE FIX applied | Web deploy commands and rig deployer named |
| S-19 | PROPOSE FIX applied | Section 10 cards with titles |
| S-20 | PROPOSE FIX applied | One pass criterion; "checklist" |
| S-21 | PROPOSE FIX applied | Rig, portal, host step in Terms |

## ZoomOut (14)

| ID | Result | Note |
| --- | --- | --- |
| Z1 | PROPOSE FIX applied | 1.2 Threats addressed and not addressed |
| Z2 | PROPOSE FIX applied | Author decision 3: no future `issued_at`; marks write t; mark more than 2 s ahead is unreadable |
| Z3 | PROPOSE FIX applied | Author decision 4: disarm takes no signer lock; `/run/lock/vertex-arm-void.lock` removed (host mark uses its sibling lock) |
| Z4 | PROPOSE FIX applied | `arm_record_common.py`, three byte-equal copies, digest test |
| Z5 | PROPOSE FIX applied | `armExpired` and its template removed |
| Z6 | PROPOSE FIX applied | Decided: author decision 1 keeps protection after expiry; alert is a follow-up card |
| Z7 | PROPOSE FIX applied | Same as S9; data-flow sketch in 3.0 |
| Z8 | PROPOSE FIX applied | Single-entry cache |
| Z9 | PROPOSE FIX applied | Rejected in-process verifier named in 3.1 |
| Z10 | PROPOSE FIX applied | Signer post-write kill-switch step and its test removed |
| Z11 | PROPOSE FIX applied | Bridge arm container pre-check removed; the signer's refusals are used |
| Z12 | PROPOSE FIX applied | Reason for the signer audit location stated |
| Z13 | PROPOSE FIX applied | Fallback kept with a removal card |
| Z14 | PROPOSE FIX applied | Gate tests in `test_arm_record.py`, watchdog tests in `test_arm_killswitch.py` |

## CONTEST and DECLINE

- CONTEST DC-6 (part: "let `require_armed` call `status()`"): the order path is one of the observers that make a kill switch permanent. With the cache, the 10 s back-off and the 1 s timeout it costs file reads after the first check, and it writes a mark only when the order is refused anyway.
- DECLINE IC-1 (part: background verifier thread): author decision 5 keeps verification synchronous; the 1 s timeout and 10 s back-off bound the cost.
- DECLINE IC-4: a host path unit and a signer `void` command are new root code outside the concept. The residual window is documented; kept as a follow-up candidate.
- DECLINE IC-5 (part: alert and portal Renew in this PR): author decision 7. After expiry protection keeps working (author decision 1), so neither is a safety need.

## ESCALATE (facts only the owner has)

1. Rig deployer: where it lives and who changes it for the three new payloads (follow-up card, before the host step).
2. market-watch-bot card: confirm that its owner lands the arm-path change before the host step, because its go-live gate reads DISARMED until then.
3. Production watchdog setting `WATCHDOG_RESTART_ENABLED`: if it is on, a node that is `degraded` because protection is enabled but the node is disarmed may be restarted repeatedly (section 4).

## Escalations closed by the author (2026-11-30)

1. Rig deployer: no repo file; the host-step operator substitutes the base64 payloads into install-recovery.sh (same mechanism as __SERVICE_PY__). Kept as a section 9 checklist item; no owner fact needed.
2. market-watch-bot: follow-up card filed; it gates the host step, not this PR.
3. WATCHDOG_RESTART_ENABLED=false on the trading host (read-only check of the watchdog container env, 2026-11-30); restart cooldown 300 s. No restart loop risk today.
