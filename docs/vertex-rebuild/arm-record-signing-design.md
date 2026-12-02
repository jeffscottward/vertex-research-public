# PR 3 design: signed arm record with a 7-day lifetime

Status: version 2, after goldfish review (`fix-plan/pr3/review/goldfish_review_report.md`). Private: do not copy this file to the repository, a commit, a PR or any public place.
Base: worktree `vertex-research-public-wt-arm-record-signing`, commit `a3c46ea86`.
Inputs: `fix-plan/pr3/concept.md` (fixed inputs 1-7, proposed design A-H) and `fix-plan/plan.md` sections 4.3 and 9. These paths are relative to `~/Documents/reports/vertex-gauntlet-council-audit/full-private/`.

## 0 Terms

- R: the runtime root on the trading host, `/opt/vertex-exec-node`. Compose names the same directory `${VERTEX_QUANT_HOST_ROOT}`.
- Repository paths are relative to `infra/quant-vps/` unless they start with `packages/`, `apps/`, `scripts/`, `tests/` or `docs/`. Example: `exec-node/runtime/nautilus/arm_gate.py`.
- The node: container `nautilus-trader` (Python 3.12, uid 10001). Its gate is `exec-node/runtime/nautilus/arm_gate.py`.
- The watchdog: container `watchdog` (uid 10001), code `exec-node/runtime/watchdog/watchdog.py`.
- The bridge: the root systemd service `vertex-ibkr-recovery` (`recovery/vertex_ibkr_recovery.py`, host Python 3.10). The portal calls it through Caddy, the reverse proxy in front of it (request timeout 15 s).
- The signer: the new host program `recovery/vertex_arm_signer.py` (root, host Python 3.10, standard library and the `openssl` binary).
- The rig: the owner's workstation. It runs `exec-node/runtime/scripts/nautilus-arm.sh` and the deploy scripts, and reaches the trading host over ssh as the alias `quantvps`.
- `omp-approve`: the rig's human approval gate. It shows an Approve text and, after the owner approves, runs exactly the command it showed.
- The portal: the Vertex web app (`apps/web`, server code in `packages/api`). Its "Mission control" page shows the node badge: the engine-state label (`running-armed`, `running-disarmed`, ...) derived from the bridge status.
- Host step: the separate, owner-approved step that installs this PR on the trading host (section 9). It is not part of the PR.
- Arm record: the file `R/arm/ARMED` whose valid content makes the node ARMED.
- Void mark: a small file that holds one UTC time. A record whose `issued_at` is at or before that time is void.
- Kill switch: the file `R/data/KILL_SWITCH` (`/app/data/KILL_SWITCH` in the containers).
- t: the current time in whole UTC seconds (`int(clock())`).
- Skew: `CLOCK_SKEW_SECONDS = 2`. All writers use the same host kernel clock; 2 s covers rounding and process start.
- Signer audit: `R/arm/arm-audit.log` (JSON lines, written only by the signer). Node audit: `R/data/nautilus/arm-audit.jsonl` (written by the node, unchanged). Progress log: section 10 of `fix-plan/plan.md` (operator notes during the host step).
- Owned runtime overlay: the files under `exec-node/runtime/` whose SHA-256 digests `OwnedRuntimeTests` pins in groups: `unchanged` (equal to the frozen file), `path_changed` (only the root path differs), `safety_fix` and `signal_removal` (reviewed changes). Frozen file: a file of the original node image, listed in `frozen-manifest.sha256` and not edited in this repository.
- `exec_node.py verify`: the read-only post-deploy check of the runtime root. It proves, among other things, that no arm record exists after a deploy (a deploy must never arm).
- Concept item X: proposed design item X of `concept.md` (summary in 2.3).

## 1 Problem and scope

### 1.1 Problem

Today (`a3c46ea86`) the arm record is the unsigned JSON file `R/data/nautilus/ARMED` with no expiry. `R/data` is mounted read-write into the node and the watchdog. The arm CLI inside the node (`arm_cli arm`) writes the record. The bridge runs that CLI with `docker exec`; the rig script runs it over ssh behind `omp-approve`. A kill switch voids the record by deleting it (gate `ArmGate.status`, watchdog `clear_arm_record_on_kill_switch`).

Impact: any process that can write `R/data/nautilus/` can arm the node, and the arm lasts until someone removes it. This includes both containers and any process that mounts R by mistake. An arm that nobody renews never ends.

### 1.2 Threats addressed and not addressed

Addressed:

- A writer under R other than the signer: a container, a mount mistake (for example a container that mounts all of R, as `portfolio-ui` did before PR 1), or a root process that publishes data (`status/collect.py`). It cannot make a valid record because it cannot read the key in `/etc/vertex-arm`.
- A stale arm: every record ends 7 days after it was issued.
- A restored copy of an old record: void marks make it void.
- A kill switch removed after an observer saw it: the observer's void mark keeps the record void.

Not addressed:

- Root on the trading host. Root holds the key.
- A compromised node process. The gate runs inside that process.
- A kill switch created and removed before any observer saw it (section 4, row "kill switch removed before anything observed it").

### 1.3 Goals

- Only a holder of the root-only key on the trading host can create a valid record.
- A record is valid for at most 7 days. After expiry the node refuses orders that add risk; cancels and orders that close or reduce a position still pass (2.2).
- No container can write the record.
- Disarm and the kill switch need no key: the node, the watchdog, or the signer `disarm` (no key, no running node) can each void a record. Once any observer (node or watchdog) has seen a kill switch, or a disarm has run, a deleted kill switch or a restored old record does not make the node ARMED again.

### 1.4 Non-goals

Arming the node, restarting a unit, changing a risk setting, the host step (section 9), order policy beyond the expiry rule in 2.2, the PR 4 sign-in step-up (the planned password step-up for portal sign-in, `fix-plan/pr4-sign-in-design.md`), a portal "Renew" button, and a pre-expiry alert (follow-up card, section 10).

### 1.5 Success criteria

- Every test in section 8 passes in CI, and the signer tests also pass on the host as root during `install-recovery.sh`.
- The host step checklist (section 9) ends with the node `running-disarmed`, detail `no_arm_record`, and every mount as in 3.3.
- After the owner arms: status `armed`, `expires_at` 7 days later, and a restored older record reads `arm_record_voided`.

## 2 Fixed inputs

### 2.1 Owner decisions

From the concept brief (owner decisions 2026-11-29) and plan.md sections 4.3 and 9. Not open for change:

1. Arming comes from the rig command line and from the Vertex portal. The signing key lives on the trading host in a root-only file outside every container mount. A host signer, called by the bridge, writes the record.
2. A record lives 7 days: `expires_at` = issue time + 7 days.
3. Arming is hard (signed, written from outside every container, mounted read-only into the node). Disarming and the kill switch stay easy (the node and the watchdog keep a writable kill-switch location).
4. A kill switch voids the arm record. A persistent void-before mark, advanced by a kill switch and by a disarm, implements this. A deleted kill switch or a restored copy of an old record never re-arms the node.
5. The signed payload holds a record ID and the issue and expiry times. The image version and a host identifier are candidates; this document accepts or rejects each with a reason (3.2).
6. Every consumer is in scope: `exec-node/runtime/nautilus/arm_gate.py`, `exec-node/runtime/nautilus/arm_cli.py`, `exec-node/runtime/scripts/nautilus-arm.sh`, `exec-node/runtime/watchdog/watchdog.py`, the bridge route `/nautilus/arm` in `recovery/vertex_ibkr_recovery.py`, `packages/api/src/server/nautilus-arm.ts`, `packages/api/src/server/golive-send-gate.ts`, `status/collect.py`, `exec-node/exec_node.py`, `exec-node/runtime/scripts/lib.sh`, and the restart probe in `scripts/exec-restart/engines.ts`.
7. The PR changes code and tests only. The host step (key creation, compose change, image rebuild, restart) is a separate owner-approved step.

### 2.2 Author decisions (part of the owner merge review)

These go beyond the concept. The owner confirms or rejects them when reviewing the PR for merge.

1. Expiry blocks only orders that add risk. When the only failing check is expiry (signature valid, record not void, void marks readable, image version equal, no kill switch), `cancel_order` passes, and `place_order` passes when the order policy decision is a close or reduction (`ALLOW_POSITION_CLOSE` or `ALLOW_SPREAD_CLOSE`). The status detail is `arm_record_expired` and `armed` is false. This is stricter than today, which has no expiry at all.
2. The protection daemons start at runner construction when the node is armed or "valid but expired". When protection is enabled in the configuration but the node is otherwise disarmed, node health is `degraded`.
3. At start the node retries a verification that could not run (bounded: 3 attempts, 1 s apart) before it decides.
4. A gate built without explicit public key and void mark paths derives them from the directory of the record path (3.6). A mark whose directory is missing or cannot be read is unreadable, so the gate is DISARMED (fail closed). This covers the market-watch-bot order bridge until its follow-up card lands (section 10).

### 2.3 Concept items (summary)

| Item | Concept proposal, one line |
| --- | --- |
| A | Record v2: JSON envelope `{schema, key_id, payload, signature}`; Ed25519 over a context string plus the payload bytes; no canonical JSON |
| B | Files: private key `/etc/vertex-arm/signing-key.pem`; `R/arm/` read-only into the node with `ARMED`, public key, host void mark, signer audit |
| C | Host signer with `init-key`, `arm`, `disarm`; `arm` takes a lock, refuses under the kill switch, checks the image version, picks `issued_at` after every mark, signs, writes atomically, reads back; `disarm` needs no key |
| D | The gate verifies with `openssl pkeyutl -verify -rawin`; result cached by record and key bytes; a tool error means DISARMED and is not cached |
| E | Three void marks (host, node, watchdog); void when `issued_at` <= the largest; the node marks under a kill switch and on an image change |
| F | Check order; new details `arm_record_expired`, `arm_record_voided`, `void_mark_unreadable`; `status()` pure, `observe()` writes the node mark |
| G | Portal: `expiresAt` (optional on the wire), new details, "Armed until"; step-up, reason, statement and audit rows unchanged |
| H | No key backup; `init-key --rotate` makes a new pair and deletes the record |

### 2.4 Measured facts

Measured 2026-11-30 (node image `ibkr-nautilus-exec-node-nautilus:phase01`, host `quantvps`, `python3 -V`, `openssl version`, `pip show cryptography` in the node): the node image has Python 3.12, `openssl` and `cryptography` 45.0.7; the host has Python 3.10 and OpenSSL 3.0.2; exec-node and bridge tests run under plain `python3 -I` with the standard library only; `openssl pkeyutl -sign|-verify -rawin` with an Ed25519 key works on OpenSSL 3.0.2, 3.0.22 and 3.6.5.

Checked on OpenSSL 3.6.5, 2026-11-30: with `-rawin` and Ed25519, `pkeyutl` needs the message as a file (`-in <file>`). Reading the message from stdin fails with "unable to determine file size for oneshot operation". The signature may go to stdout (64 bytes). `-verify` prints `Signature Verified Successfully` (exit 0) or `Signature Verification Failure` (exit 1) on stdout.

## 3 Design

### 3.0 Overview

Components and trust boundary:

```text
root on the host                                   containers (uid 10001)
-----------------------------------------------    -------------------------------------
portal -> API -> bridge (root) --+                  node: gate verifies R/arm/ARMED (ro),
rig -> ssh quantvps (root) ------+-> signer           writes R/arm-state/node/VOID_BEFORE
                                     | key: /etc/vertex-arm (no mount)
                                     | writes R/arm/{ARMED,VOID_BEFORE,arm-audit.log}
                                                    watchdog: writes R/arm-state/watchdog/VOID_BEFORE
```

Flows:

- Arm: portal or rig -> signer `arm`: checks, signs, replaces `R/arm/ARMED`, then raises the host mark to `issued_at - 1` (every earlier record becomes void), then reads the node status back.
- Disarm: portal or rig -> signer `disarm`: raises the host mark to t first, then deletes `ARMED`. Fallback without the signer: `arm_cli disarm` in the node raises the node mark to t.
- Kill switch: the node (`observe()`, on start, heartbeat, `/health`, every order check) and the watchdog (every cycle) raise their own mark to t while the kill switch exists.

Invariant: the node is ARMED only for a record signed with the host key, issued after every void mark, not expired, for the running image version, with no kill switch present. Marks only move later, except that the signer `disarm` replaces an unreadable mark with t.

### 3.1 Alternatives considered

| Option | Rejected because |
| --- | --- |
| Verify in the node with `cryptography` (present in the node image) | The exec-node and bridge tests run under `python3 -I` with the standard library only, and the signer runs on host Python 3.10 without `cryptography`. With `openssl` the signer, the gate and every test use one mechanism. The cost (process start, temp files, timeout) is bounded by the cache and the 1 s timeout (3.5) |
| Verify in a background thread and read only the cache on request paths | Adds a thread and a "pending" state. The cache plus the 10 s back-off after a failed run keeps request paths to file reads after the first verification (author decision 5) |
| HMAC with a shared secret | The node would need the secret to verify, so the node could also create records |
| No signature: rely on the root-owned, read-only `R/arm` mount | Any root process that writes under R by mistake, or a future mount error, could arm the node. The signature removes that class (1.2) |
| Keep "delete the record on kill switch" | The node cannot delete a file on a read-only mount, and a restored copy would arm again |
| One void mark | The node and the watchdog run as the same uid. With one writable mark either container could lower it. Separate marks, each read-only to the other, keep each void in place |
| Expiry enforced by the bridge or the portal | The node is the last check before IBKR; another host's clock and code path would add a second decision without adding safety |
| Hard expiry that also blocks protective orders | On day 7 the protection daemons would fail, the node would set the kill switch and working stop orders would stay at IBKR unmanaged (review DC-2). Author decision 1 limits expiry to risk-adding orders |
| A host systemd path unit that voids on kill-switch creation | Adds a root unit and a new signer command. The container observers cover the kill switch within 10 s (node) and 30 s (watchdog). Follow-up card candidate (section 10) |

### 3.2 Record format `nautilus-arm-record-v2`

#### Payload

The payload is one JSON object with exactly these 7 keys, all string values. The field rules are the same in every layer (3.19).

| Key | Rule |
| --- | --- |
| `record_id` | UUID version 4, lowercase: `^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$` |
| `issued_at` | UTC time, whole seconds: `^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$` (exactly 20 characters) |
| `expires_at` | same form; the signer sets `issued_at` + 604800 s |
| `armed_by` | `^[A-Za-z0-9_.@][A-Za-z0-9_.@-]{0,63}$` (the bridge `ARM_ACTOR_RE`) |
| `reason` | 10 to 280 characters, one line, no character below U+0020 and no U+007F, no leading or trailing space, not starting with `-` |
| `image_version` | `^[A-Za-z0-9][A-Za-z0-9._+:-]{0,63}$` (the bridge `IMAGE_VERSION_RE`; today's value is `<label>+<12 hex><12 hex>`, from `resolve_image_version`) |
| `audit_id` | UUID version 4, lowercase (same pattern as `record_id`); the ID of the signer audit line |

Payload bytes P are produced by the signer as:

```python
json.dumps(payload, sort_keys=True, separators=(",", ":"), ensure_ascii=True).encode("ascii")
```

The gate never re-serializes P. It verifies the signature over the bytes it decoded, then parses those bytes. There is no canonical-JSON rule. The gate refuses duplicate keys (`object_pairs_hook`) and any key set other than the 7 keys. Maximum length of P: 4096 bytes.

Example P (one line in the real bytes):

```json
{"armed_by":"owner-cli","audit_id":"6f1c2b9e-0d4e-4a8f-9b1c-2a3d4e5f6a7b","expires_at":"2026-12-08T15:00:00Z","image_version":"phase01+0123456789ab0123456789ab","issued_at":"2026-12-01T15:00:00Z","reason":"Weekly arm for the approved go-live plan","record_id":"0b7e5f4a-1c2d-4e3f-8a9b-0c1d2e3f4a5b"}
```

#### Signed message and signature

- Signing context C: the 30 ASCII bytes `vertex-nautilus-arm-record-v2` followed by one LF (`0x0a`).
- Message M = C || P.
- Signature S = Ed25519 (RFC 8032, pure Ed25519, no prehash) over M, made with `openssl pkeyutl -sign -rawin`. S is exactly 64 bytes.

#### Key ID

- The public key file is PEM `-----BEGIN PUBLIC KEY-----` holding a 44-byte DER SubjectPublicKeyInfo: the 12-byte prefix `30 2a 30 05 06 03 2b 65 70 03 21 00` followed by the 32-byte Ed25519 key.
- key_id = the first 16 lowercase hex characters of SHA-256 over those 44 DER bytes.
- Computed with the standard library only (`base64` of the PEM body, `hashlib`) by `public_key_id` in the shared module (3.4). A PEM whose DER is not 44 bytes with that prefix is "not an Ed25519 public key".

#### Envelope (the file `ARMED`)

The file is one line of ASCII JSON followed by one LF:

```python
json.dumps(
    {"key_id": key_id, "payload": base64.b64encode(P).decode("ascii"),
     "schema": "nautilus-arm-record-v2", "signature": base64.b64encode(S).decode("ascii")},
    sort_keys=True, separators=(",", ":"),
).encode("ascii") + b"\n"
```

Byte layout, in order:

```text
{"key_id":"<16 hex>","payload":"<standard base64 with padding of P>","schema":"nautilus-arm-record-v2","signature":"<88 characters: standard base64 with padding of S>"}\n
```

Gate rules for the envelope: maximum file size 16384 bytes; exactly the 4 keys; `schema` equal to `nautilus-arm-record-v2`; `key_id` matching `^[0-9a-f]{16}$`; `payload` and `signature` decoded with `base64.b64decode(value, validate=True)`; decoded signature exactly 64 bytes; decoded payload 1 to 4096 bytes.

#### Candidate fields (fixed input 5)

- Image version: accepted. The gate checks it today. A record for another image version does not arm the node, so an image upgrade needs a new arm (as today). With the node void mark (3.4), a rollback to the earlier image does not revive the earlier record.
- Host identifier: rejected. The key pair is made on the trading host and the private key never leaves it (no backup, concept H). The key is the host identity. A host field would add a value to keep in sync without adding a check that the key does not already give.

### 3.3 Keys, files, owners, modes and mounts

"—" means not applicable.

| Path on the host | Owner | Mode | Writer | Readers | Container mount |
| --- | --- | --- | --- | --- | --- |
| `/etc/vertex-arm/` | root:root | 0700 | signer `init-key` | signer | — |
| `/etc/vertex-arm/signing-key.pem` (Ed25519 private key, PKCS#8 PEM) | root:root | 0600 | signer `init-key` | signer (`openssl -inkey`) | — |
| `R/arm/` | root:root | 0755 | signer | node | node `/app/arm:ro` |
| `R/arm/ARMED` (record) | root:root | 0644 | signer `arm`; deleted by `disarm` and `init-key --rotate` | node | via `/app/arm:ro` |
| `R/arm/arm-signing-public.pem` | root:root | 0644 | signer `init-key` | node, signer | via `/app/arm:ro` |
| `R/arm/VOID_BEFORE` (host mark) | root:root | 0644 | signer | node, signer | via `/app/arm:ro` |
| `R/arm/VOID_BEFORE.lock` | root:root | 0600 | signer | — | via `/app/arm:ro` (unused by the node) |
| `R/arm/arm-audit.log` (signer audit, JSON lines) | root:root | 0600 | signer | owner (root) | via `/app/arm:ro` (node cannot read it: mode 0600) |
| `R/arm-state/` | root:root | 0755 | host step | — | — (its subdirectories are mounted) |
| `R/arm-state/node/` | 10001:10001 | 0700 | node | node, signer | node `/app/arm-state/node` (read-write) |
| `R/arm-state/node/VOID_BEFORE` (node mark) | 10001:10001 | 0644 | node (`observe`, `disarm`); signer `disarm` repair | node, signer | as above |
| `R/arm-state/node/VOID_BEFORE.lock` | 10001:10001 | 0600 | node, signer | — | as above |
| `R/arm-state/watchdog/` | 10001:10001 | 0700 | watchdog | watchdog, node, signer | watchdog `/app/arm-state/watchdog` (read-write); node `/app/arm-state/watchdog:ro` |
| `R/arm-state/watchdog/VOID_BEFORE` (watchdog mark) | 10001:10001 | 0644 | watchdog; signer `disarm` repair | node, signer | as above |
| `R/arm-state/watchdog/VOID_BEFORE.lock` | 10001:10001 | 0600 | watchdog, signer | — | as above |
| `R/data/KILL_SWITCH` | unchanged | unchanged | node, watchdog, owner | all | unchanged (`R/data` read-write into node and watchdog) |
| `R/data/nautilus/arm-audit.jsonl` (node audit) | unchanged | unchanged | node | owner | unchanged |
| `R/data/nautilus/ARMED` (old path) | — | — | nobody | nobody | the gate no longer reads it; the signer `disarm` deletes it if present |
| `/run/lock/vertex-arm-signer.lock` | root:root | 0600 | signer `arm` and `init-key` (one at a time) | — | — |
| `/opt/vertex-ibkr-recovery/vertex_arm_signer.py`, `arm_record_common.py` | root:root | 0644 | `install-recovery.sh` | bridge, owner over ssh | — |

Rules:

- Mounts are directories, never single files. The signer replaces `ARMED` with a rename (new inode); a directory bind shows the new file at once, a file bind would keep the old inode.
- `/etc/vertex-arm` is outside R. The compose invariants test already allows only binds of directories below R (`ROOT_BIND` in `compose-invariants.test.ts`), so no container can mount the key directory.
- Node and watchdog share uid 10001. The read-only mount flag, not the file mode, keeps the node from writing the watchdog mark and keeps both from writing `R/arm`.
- The watchdog mounts neither `R/arm` nor `R/arm-state/node`.
- The signer audit lives in `R/arm` so that `exec_node.py` moves it with the root (`switch`) and digests it (`verify`, 3.16). The node sees only its name and size.
- Lock files: the host step creates the node and watchdog lock files with owner 10001. When the signer creates a node or watchdog lock or mark, it sets owner 10001:10001 (`mark_owner`), so the containers can still use them afterwards.

Compose (`exec-node/runtime/docker-compose.yml`), changes only:

```yaml
  nautilus-trader:
    environment:
      KILL_SWITCH_PATH: /app/data/KILL_SWITCH                        # unchanged
      NAUTILUS_ARMED_PATH: /app/arm/ARMED                            # was /app/data/nautilus/ARMED
      NAUTILUS_ARM_PUBLIC_KEY_PATH: /app/arm/arm-signing-public.pem   # new
      NAUTILUS_ARM_HOST_VOID_PATH: /app/arm/VOID_BEFORE                # new
      NAUTILUS_ARM_NODE_VOID_PATH: /app/arm-state/node/VOID_BEFORE     # new
      NAUTILUS_ARM_WATCHDOG_VOID_PATH: /app/arm-state/watchdog/VOID_BEFORE  # new
      NAUTILUS_ARM_AUDIT_PATH: /app/data/nautilus/arm-audit.jsonl      # unchanged
    volumes:
      - ${VERTEX_QUANT_HOST_ROOT:-.}/data:/app/data
      - ${VERTEX_QUANT_HOST_ROOT:-.}/arm:/app/arm:ro
      - ${VERTEX_QUANT_HOST_ROOT:-.}/arm-state/node:/app/arm-state/node
      - ${VERTEX_QUANT_HOST_ROOT:-.}/arm-state/watchdog:/app/arm-state/watchdog:ro
  watchdog:
    environment:
      NAUTILUS_ARM_WATCHDOG_VOID_PATH: /app/arm-state/watchdog/VOID_BEFORE  # new
    volumes:
      - ${VERTEX_QUANT_HOST_ROOT:-.}/data:/app/data
      - ${VERTEX_QUANT_HOST_ROOT:-.}/watchdog:/app/watchdog:ro
      - ${VERTEX_QUANT_HOST_ROOT:-.}/arm-state/watchdog:/app/arm-state/watchdog
```

The comment above `nautilus-trader` changes to: "The node starts DISARMED. Only a signed owner arm record in arm/ARMED (written by the host signer) lets it submit orders. After the record expires (7 days), only cancels and orders that close or reduce a position pass."

### 3.4 Void marks

#### File format

One line: `YYYY-MM-DDTHH:MM:SSZ` followed by an optional LF (20 or 21 bytes). UTC, whole seconds.

#### One implementation

The mark functions, the time format and `public_key_id` live in one standard-library module, `arm_record_common.py`. The source is `exec-node/runtime/nautilus/arm_record_common.py`. Byte-equal copies are `exec-node/runtime/watchdog/arm_record_common.py` (the watchdog image does not contain the `nautilus` package; its Dockerfile already copies the whole `watchdog/` directory) and `recovery/arm_record_common.py` (installed next to the signer, which runs on host Python 3.10). A test compares the SHA-256 of the three files (8.1). The gate, the watchdog and the signer import it; none of them has its own copy of these rules.

#### Reading marks

For a configured path and `now`:

- The file is missing and its directory exists: no mark (`value None`, readable).
- The directory is missing, any other `OSError`, a file larger than 64 bytes, content that does not match the format or does not parse: unreadable.
- A value greater than `now + CLOCK_SKEW_SECONDS`: unreadable. All writers write t from the same kernel clock, so a later value is a fault.
- Otherwise: the value, readable.

#### Writing marks

Writers only move a mark later, under the sibling lock `<path>.lock`:

1. Open `<path>.lock` with `O_RDWR | O_CREAT`, mode 0600 (and owner `owner` when given). Take `fcntl.flock(LOCK_EX)`, polling every 50 ms until `lock_timeout`; on timeout raise `OSError("void mark lock busy")`. Lock waits: 0.5 s in the node, 2 s in the watchdog and the signer.
2. Read the current mark with `read_void_mark(path, now)`. If it is readable and `current >= value`, return False (nothing written).
3. Otherwise (missing, unreadable or lower): write `format_utc(value) + "\n"` to `.<name>.<pid>.tmp` in the same directory, `fsync`, `chmod 0644`, `chown(owner)` when given, `os.replace` onto the path, `fsync` the directory. Return True.

Every writer writes `value = t`, except signer `arm`, which writes `issued_at - 1` (always below t). Step 3 replaces an unreadable mark with t. This never makes a record valid: every record was issued at or before its signing time, which is at or before t.

#### Void rule

A record is void when `issued_at <= max(readable marks)`. If any configured mark is unreadable, the node is DISARMED with detail `void_mark_unreadable`.

#### Writers

| Mark | Writer | When | Value |
| --- | --- | --- | --- |
| host | signer `init-key` | key created or rotated | t |
| host | signer `arm` | after the new record is written | `issued_at - 1` (every earlier record is void) |
| host | signer `disarm` | first step, always | t |
| node | `ArmGate.observe()` | the record decodes (signature not required), and the kill switch is active or its `image_version` differs, and the node mark is missing or below its `issued_at` | t |
| node | `ArmGate.observe()` | node mark unreadable | t (repair) |
| node | `ArmGate.disarm()` (`arm_cli disarm`) | always | t |
| node, watchdog | signer `disarm` | that mark is unreadable | t (repair, owner 10001) |
| watchdog | watchdog check cycle | kill switch present; t is taken before the kill-switch check | t |

"Decodes" means: envelope valid (check 2) and the payload parses with a valid `issued_at` and `image_version`. A mark only voids, so the node may write it for a record whose signature it has not checked (verify fault, expired record).

### 3.5 Gate verification and check order

#### Evaluation

`ArmGate._evaluate(now)` runs the record checks in this order and stops at the first failure. `record_detail` is the detail of the first failed check, or `armed` when all pass. Expiry is checked separately (author decision 1).

| # | Check | Failure detail |
| --- | --- | --- |
| 1 | `ARMED` can be opened | `FileNotFoundError` or `NotADirectoryError`: `no_arm_record`; other `OSError`: `invalid_arm_record` |
| 2 | Envelope valid (3.2 envelope rules; size <= 16384 bytes) | `invalid_arm_record` |
| 3 | Public key file readable (<= 4096 bytes) and an Ed25519 PEM | `arm_signature_unchecked` |
| 4 | Envelope `key_id` equals the key_id of the public key | `invalid_arm_record` |
| 5 | Signature valid over C \|\| P (cache, then `openssl`) | verification failure: `invalid_arm_record`; tool missing, timeout, unexpected output or back-off: `arm_signature_unchecked` |
| 6 | Payload valid (UTF-8 JSON object, exactly the 7 keys, no duplicate key, every rule of 3.2) | `invalid_arm_record` |
| 7 | `0 < expires_at - issued_at <= 604800` | `invalid_arm_record` |
| 8 | `issued_at <= now` | `invalid_arm_record` |
| 9 | `image_version` equals the running image version | `image_version_changed` |
| 10 | Every configured void mark readable (3.4) | `void_mark_unreadable` |
| 11 | `issued_at > max(readable marks)` | `arm_record_voided` |

Then `expired = (record_detail == "armed" and now >= expires_at)`, and the kill switch is read: `os.stat(kill_switch_path)` succeeds means active; `FileNotFoundError` or `NotADirectoryError` means not active; any other `OSError` means active (fail closed).

Reported status:

- `armed` = `record_detail == "armed"` and not `expired` and not kill switch.
- `close_only` (new) = `record_detail == "armed"` and `expired` and not kill switch. In this state cancels and closing or reducing orders pass (3.6).
- `detail` = `kill_switch_active` when the kill switch is active; else `arm_record_expired` when `expired`; else `record_detail`. The kill switch wins the detail even with no record, as today.
- `record` = the parsed payload dict when checks 1-6 passed, else None.

Detail list (`ArmStatus.detail`, `arm_cli status`, bridge `arm.detail`, portal `NAUTILUS_ARM_DETAILS`):

| Detail | Meaning | New |
| --- | --- | --- |
| `armed` | valid, unexpired, not void, same image, no kill switch | no |
| `no_arm_record` | no `ARMED` file | no |
| `invalid_arm_record` | envelope, key ID, signature, payload, lifetime or issue time not valid | no |
| `image_version_changed` | record for another image version | no |
| `kill_switch_active` | kill switch file present | no |
| `arm_record_expired` | `now >= expires_at`, everything else valid; cancels and closing or reducing orders still pass | yes |
| `arm_record_voided` | `issued_at <=` a void mark | yes |
| `void_mark_unreadable` | a void mark cannot be read, its directory is missing, or it holds a time more than 2 s ahead | yes |
| `arm_signature_unchecked` | the public key is missing or not Ed25519, or `openssl` is missing, timed out, answered unexpectedly, or failed less than 10 s ago | yes (section 5) |
| `gate_not_configured` | module gate not configured (`current_status`) | no |

#### Signature verification

- `openssl pkeyutl -verify -pubin -rawin` in a private temporary directory (mode 0700). The gate writes the message, the signature and the public key bytes it already read (so `openssl` checks the same key bytes the cache key uses) to 0600 files there. Exit 0 with stdout `Signature Verified Successfully`: True. Exit 1 with `Signature Verification Failure`: False. Anything else, `OSError` or timeout: None (tool fault).
- Timeout `VERIFY_TIMEOUT_SECONDS = 1.0`. The node healthcheck gives `/health` 2 s (`urlopen(..., timeout=2)`); the watchdog health GET uses 3 s.
- `openssl` runs outside `self._lock`. The lock guards only the cache.
- `openssl` path: `shutil.which("openssl", path="/usr/local/bin:/usr/bin:/bin")`, resolved once in `__init__`.

#### Verification cache

- One entry per `ArmGate`: the last key `sha256(record_file_bytes + b"\0" + public_key_file_bytes)`, its result, and the time of a fault.
- True and False stay until the key changes.
- None (tool fault) is kept for `VERIFY_RETRY_SECONDS = 10`. During that time check 5 returns `arm_signature_unchecked` without starting a process. `ArmGate.retry_verify_now()` clears it (used at start, 3.9, and by tests).
- Checks 6-11, expiry and the kill switch run on every call, so expiry, marks and the kill switch take effect without a new process.

#### Status and observe

- `ArmGate.status()`: writes no persistent state (it may create and remove a private temporary directory for `openssl`). Used by `arm_cli status`, `arm_gate arm-read`, `preview`, `current_status()` and the second check in `place_order`.
- `ArmGate.observe()`:
  1. Take t; run `_evaluate(t)`.
  2. If the node mark is unreadable: raise it to t; audit `void_mark_repaired`.
  3. If the record decodes (3.4), and the kill switch is active or its `image_version` differs, and the node mark is missing or below its `issued_at`: raise the node mark to t; audit `arm_voided` with `reason` (`kill_switch_active` or `image_version_changed`), `record_id` and `void_before`.
  4. An `OSError` from a write: audit `void_mark_write_failed` (best effort).
  5. In all cases, return the status of the evaluation from step 1. A write only voids, so that status is never more armed than the state after the writes. No second evaluation runs.
- `require_armed(action, source, *, allow_expired=False)` calls `observe()`. It passes when `armed`, or when `allow_expired` and `close_only`. Otherwise it raises `DisarmedError`.
- Module function `current_observe()`: `observe()` of the configured gate, or the `gate_not_configured` status.
- Callers of `observe()` (all in the node process): `run_live.main()` at start, the heartbeat (`record_arm_state`), the `/health` handler (`arm_health_block`; Docker calls it every 10 s), `require_armed` (every `placeOrder` and `cancelOrder`), and `activate_synthetic_stop_kill_switch` right after it writes the kill switch. The order path keeps `observe()`: it is one of the observers that make a kill switch permanent, and the mark write happens only when the order is refused anyway.

#### Node disarm

1. Actor must match the actor rule (3.19), else `ArmRequestError("invalid_actor", ...)`.
2. Reason: whitespace collapsed, cut to 280 characters (as today).
3. Raise the node mark to t. `OSError`: `ArmRequestError("write_failed", type(exc).__name__)`.
4. Audit `disarmed` (actor, reason, `void_before`, `image_version`).
5. Return `(self.status(), audit_id)`. The record file stays (read-only for the node); the status reads `arm_record_voided` or `no_arm_record`.

#### Status fields

Unchanged keys stay. Values and new keys:

- `armed_at`: `record["issued_at"]` when `armed` or `close_only`, else None.
- `armed_by`: `record["armed_by"]` when `armed` or `close_only`, else None.
- `expires_at` (new): `record["expires_at"]` when `armed` or `close_only`, else None.
- `record_id` (new): `record["record_id"]` when `armed` or `close_only`, else None.
- `close_only` (new): bool.
- `record`: the verified payload dict (checks 1-6 passed), else None.

#### Removed from `arm_gate.py`

`ArmGate.arm`, `ArmGate._write_record`, `ArmGate._clear_record_for_kill_switch`, `ArmGate._read_record`, `_valid_record`, `invalidate_stale_record`, `ARM_RECORD_SCHEMA = "nautilus-arm-record-v1"` (replaced by v2). Nothing in the node can write an arm record.

### 3.6 Effect on protective orders

The protection daemons are frozen files: `nautilus/ibkr_staged_protection.py` and `nautilus/ibkr_synthetic_stops.py`. They call only `arm_gate.place_order` and `arm_gate.cancel_order` and none of the removed methods, so they work unchanged against the v2 gate.

`place_order`:

1. `require_armed("placeOrder", source, allow_expired=True)`.
2. Inside the reservations lock: `status = current_status()`. Neither `armed` nor `close_only`: refuse `disarmed` (as today).
3. `decision = _evaluate_order(...)`.
4. If `status.close_only` and `decision.allowance` is not in `RISK_REDUCING_ALLOWANCES = (ALLOW_POSITION_CLOSE, ALLOW_SPREAD_CLOSE)`: refuse `OrderPolicyError("disarmed", "node is disarmed (arm_record_expired)")`.

`cancel_order`: `require_armed("cancelOrder", source, allow_expired=True)`.

| Node state | New risk | Protective sell (close) | Cancel | Daemon at runner start |
| --- | --- | --- | --- | --- |
| `armed` | passes policy | passes | passes | starts |
| `arm_record_expired` (`close_only`) | refused | passes | passes | starts |
| kill switch, voided, invalid, image changed, no record | refused | refused | refused | not started; health `degraded` when protection is enabled |
| `void_mark_unreadable`, `arm_signature_unchecked` | refused | refused | refused | not started; health `degraded` when protection is enabled |

The last two rows are faults of the trading host or the node image, not owner decisions. They block protection, as any disarm does today. A running daemon that is refused fails, and the existing synthetic-stop watchdog in `run_live` sets the kill switch and stops the runner. Health `degraded` and the existing alert on the arm state show it. The signer `disarm` repairs an unreadable mark (3.10); the back-off retries the verification every 10 s.

Startup (`PrototypeRunner.__init__`): the daemons start when `status.armed or status.close_only`. When protection is enabled but the node is otherwise disarmed, `synthetic_stops_required` stays True and `synthetic_stops_detail` is `"disarmed"`, so `/health` reports `degraded` (the existing rule `synthetic_stops_required and not synthetic_stops_armed`).

### 3.7 `arm_cli.py`

- Remove the `arm` subcommand and its arguments. `python -m nautilus.arm_cli arm ...` then fails with an argparse usage error (exit 2). The docstring says: "Arming is done by the host signer (/opt/vertex-ibkr-recovery/vertex_arm_signer.py); nothing in the container can arm the node."
- `status --json`: `gate.status()`. Output adds `expires_at`, `record_id` and `close_only`.
- `disarm --by <actor> [--reason <text>] --json`: `gate.disarm(...)` raises the node mark. Exit 0 with status and `audit_id`; `ArmRequestError` exit 2 with `nautilus-arm-error-v1`. This is the fallback that needs no host signer.
- Exit codes stay 0 / 2 / 3.

### 3.8 Gate construction and `arm-read`

`ArmGate(armed_path, image_version, *, public_key_path=None, host_void_path=None, node_void_path=None, watchdog_void_path=None, kill_switch_path=None, ...)`. When a path is None, the gate derives it from the arm directory `A = armed_path.parent` (author decision 4):

| Path | Derived value |
| --- | --- |
| public key | `A/arm-signing-public.pem` |
| host mark | `A/VOID_BEFORE` |
| node mark | `A.parent/arm-state/node/VOID_BEFORE` |
| watchdog mark | `A.parent/arm-state/watchdog/VOID_BEFORE` |
| kill switch | `A.parent/data/KILL_SWITCH` |

A gate built with the old record path `R/data/nautilus/ARMED` derives paths whose key and mark directories do not exist: `arm_signature_unchecked` or `void_mark_unreadable`, so DISARMED. The two owner tools (`release_close_reservation`, `release_open_risk`) build `ArmGate(path, "owner-tool", audit_path=...)` for `_audit` only; that still works.

`gate_from_env(env)` reads `NAUTILUS_ARMED_PATH` (default `./arm/ARMED`), `NAUTILUS_ARM_PUBLIC_KEY_PATH`, `NAUTILUS_ARM_HOST_VOID_PATH`, `NAUTILUS_ARM_NODE_VOID_PATH`, `NAUTILUS_ARM_WATCHDOG_VOID_PATH`, `KILL_SWITCH_PATH` (unset: derived as above) and `NAUTILUS_ARM_AUDIT_PATH` (default `./data/nautilus/arm-audit.jsonl`). No code reads `./data/nautilus/ARMED`.

`python -m nautilus.arm_gate arm-read --json` prints `{"schema":"vertex-exec-arm-read-v1","armed":bool,"kill_switch_active":bool,"detail":"<detail>","expires_at":"<UTC>"|null}` from `gate_from_env(env).status()`. Exit 0; any exception exit 3 with `{"error":"unexpected","detail":"<type>"}`. It replaces the restart probe's use of the private methods `_read_record` and `_kill_switch_active` (3.17).

### 3.9 `run_live.py`

- `main()`: `gate = arm_gate.gate_from_env(); arm_gate.configure(gate)`. Then up to `STARTUP_VERIFY_ATTEMPTS = 3` times, 1 s apart: `gate.retry_verify_now(); status = gate.observe()`, stopping when the detail is not `arm_signature_unchecked`. Replaces `invalidate_stale_record`.
- `PrototypeRunner.__init__`: starts the protection daemons when `armed or close_only` (3.6).
- `arm_health_block()`: `arm_gate.current_observe().as_dict()` without `record`.
- `record_arm_state()` (heartbeat): calls `observe()` (so a renewed record is verified on the heartbeat, before the next order); key adds `expires_at` and `close_only`.
- `activate_synthetic_stop_kill_switch()`: after the kill-switch write, `arm_gate.current_observe()` inside `try/except Exception: pass`.

### 3.10 Host signer `vertex_arm_signer.py`

Source `recovery/vertex_arm_signer.py`; installed by `install-recovery.sh` to `/opt/vertex-ibkr-recovery/` together with `arm_record_common.py`. Python >= 3.10, standard library only (no `datetime.UTC`; use `datetime.timezone.utc`). Because `-I` leaves the script directory out of `sys.path`, the signer inserts its own directory (`Path(__file__).resolve().parent`, root-owned) before it imports `arm_record_common`. External programs: `openssl` (`genpkey`, `pkey`, `pkeyutl`; host path `/usr/bin/openssl`) and `/usr/bin/docker` (`ps`, and `exec <cid> python -m nautilus.arm_cli status --json` only), all with `shell=False`, fixed env `{"PATH": "/usr/sbin:/usr/bin:/sbin:/bin", "LANG": "C.UTF-8"}`, stdin `DEVNULL`.

Run as: `/usr/bin/python3 -I -W ignore /opt/vertex-ibkr-recovery/vertex_arm_signer.py <command> ... --json`.

Output: exactly one JSON line on stdout. Errors: `{"schema":"nautilus-arm-error-v1","error":"<code>","detail":"<text, max 200 chars>"}`. stdout never contains private key bytes or the record payload base64 (the payload is not secret, but the record is read from `ARMED`, not from the signer output).

Exit codes:

| Exit | Meaning |
| --- | --- |
| 0 | done |
| 2 | refused: no record was written or changed (an audit line may be appended); also argparse usage errors |
| 3 | failed; the detail names the step. For `arm`, see "Failure after the write" below |
| 4 | `arm` only: the record was written, but the node status could not be read back |

Error codes, exits and bridge mapping: 3.18.

Every refusal after the argument and root checks, and every success, appends one line to the signer audit `R/arm/arm-audit.log`: `{"schema":"vertex-arm-signer-audit-v1","at":"<UTC>","event":"key_created|key_rotated|armed|arm_refused|arm_failed|disarmed|void_mark_repaired","audit_id":"<uuid4>",...}` with `actor`, `reason`, `record_id`, `image_version`, `issued_at`, `expires_at`, `key_id`, `error` as they apply. Append, `flush`, `fsync`; the file is created with mode 0600.

#### `init-key` command

Synopsis: `init-key [--rotate] --json`.

1. `euid == 0`, else `not_root`.
2. Take the signer lock (`SIGNER_LOCK_WAIT_SECONDS = 5.0`), else `busy`.
3. Without `--rotate`: refuse `key_exists` if `/etc/vertex-arm/signing-key.pem` exists. With `--rotate`: refuse `key_missing` if it does not exist.
4. Create `/etc/vertex-arm` (0700) and `R/arm` (0755) if missing. If either is a symlink or not owned by `Paths.key_owner_uid`, fail `write_failed` (exit 3).
5. Under `umask 077`: `openssl genpkey -algorithm ed25519 -out /etc/vertex-arm/.signing-key.pem.new`; `chmod 0600`.
6. `openssl pkey -in <new key> -pubout` -> public PEM bytes; compute key_id. Not Ed25519: fail `sign_failed` (exit 3).
7. With `--rotate` only: raise the host mark to t; delete `R/arm/ARMED` (missing is fine). This comes before the key swap, so a crash leaves the node DISARMED.
8. Write `R/arm/arm-signing-public.pem` atomically (0644). `os.replace` the new private key onto `signing-key.pem`.
9. Without `--rotate`: raise the host mark to t (creates `VOID_BEFORE`).
10. Audit `key_created` or `key_rotated` (old and new key_id). Print `{"schema":"vertex-arm-signer-key-v1","key_id":"<16 hex>","public_key":"<path>","rotated":true|false}`. Exit 0.

#### `arm` command

Synopsis: `arm --by <actor> --reason <text> --confirm-image-version <version> --json`.

Deadline `ARM_DEADLINE_SECONDS = 11.0` for the whole command; each step's timeout is `min(step timeout, time left)`. The bridge waits 12 s.

1. Validate actor, reason and version (3.19); refuse with the matching `invalid_*` code.
2. `euid == 0`, else `not_root`.
3. Take the signer lock (5 s), else `busy`.
4. Private key: exists, regular file, owner `Paths.key_owner_uid`, mode 0600. Public key: exists, Ed25519 PEM. Else `key_missing`.
5. Kill switch present (same stat rule as the gate): `kill_switch_active`.
6. `docker ps -a --filter label=com.docker.compose.service=nautilus-trader --filter label=com.docker.compose.oneoff=False --format "{{.ID}} {{.State}}"` (timeout 3 s). No row or not `running`: `not_running`. More than one row, bad ID, or any exception or error from docker: `node_unreadable`.
7. `docker exec <cid> python -m nautilus.arm_cli status --json` (timeout 3.5 s). Parse JSON, schema `nautilus-arm-status-v1`, string `image_version`. Else `node_unreadable`.
8. `image_version != --confirm-image-version`: `version_mismatch`.
9. Read the three marks. Any unreadable: `void_mark_unreadable` (detail names `host`, `node` or `watchdog`). Let `floor` = the largest readable mark and the `issued_at` of the current `ARMED` if it decodes.
10. Wait until `t > floor`, polling every 0.2 s for at most `ARM_MARK_WAIT_SECONDS = 2.0`. Still not: refuse `void_mark_ahead` (exit 2). Then `issued_at = t`, `expires_at = issued_at + 604800`, new `record_id` and `audit_id`. Because `issued_at` is after the current record's `issued_at`, two arms in the same second cannot leave both records valid.
11. Build P. Sign: write M to a 0600 file in a 0700 temporary directory; `openssl pkeyutl -sign -inkey /etc/vertex-arm/signing-key.pem -rawin -in <file>` (timeout 2 s), stdout = S. Not exactly 64 bytes or non-zero exit: `sign_failed` (exit 3).
12. Verify S with the public key file. Not True: `key_mismatch` (exit 3). This proves the public key the node reads belongs to the private key.
13. Deadline passed: `deadline` (exit 3); nothing written.
14. Write `R/arm/ARMED` atomically: temporary file in `R/arm`, `fsync`, `chmod 0644`, `os.replace`, `fsync` the directory. `OSError`: `write_failed` (exit 3); the previous record is unchanged and still valid.
15. Raise the host mark to `issued_at - 1`. The previous record no longer counts once `ARMED` is replaced; the mark makes a restored copy of it void.
16. Audit `armed` (all payload fields except the signature).
17. Read back with `arm_cli status --json`. Parsed: add `"audit_id"`, print it, exit 0 (also when `armed` is false; the detail says why). Not readable, or the deadline passed: exit 4 `readback_failed`.

Failure after the write: if step 15 fails, exit 3 `write_failed` with detail `host void mark`; audit `arm_failed`. The new record is in place and valid. A restored copy of the previous record is not yet void until the next `arm`, `disarm` or `init-key`.

Renewal: run `arm` again while armed (author decision 7). The new record replaces the old one, then step 15 voids the old one. There is no window in which neither record counts, because the gate reads only the file `ARMED`.

A kill switch created between step 5 and step 14 is not checked again by the signer: the gate reports `kill_switch_active` at once and `observe()` voids the record on the next node call (at most 10 s).

#### `disarm` command

Synopsis: `disarm --by <actor> --reason <text> --json`.

Needs no key, no running node and no signer lock. Deadline `DISARM_DEADLINE_SECONDS = 10.0` (bridge 12 s).

1. Validate actor and reason (3.19).
2. `euid == 0`, else `not_root`.
3. t. Raise the host mark to t (mark lock wait 2 s). If the host mark is unreadable, replace it with t. `OSError` or lock timeout: exit 3 `write_failed` (detail `host void mark`). From here every record issued at or before t is void.
4. Repair: for the node and watchdog marks, if the file is unreadable (including more than 2 s ahead), replace it with t, owner `Paths.mark_owner`, mode 0644, under that mark's lock. Audit `void_mark_repaired` per file. This never makes a record valid (3.4).
5. Delete `R/arm/ARMED` and the old-path file `R/data/nautilus/ARMED` (missing is fine). `OSError`: exit 3 `write_failed` (detail names the file); the host mark from step 3 already voids the record.
6. Audit `disarmed`.
7. Read back only if at least 7 s of the deadline remain (docker ps 3 s, exec 3.5 s). Parsed: print it with `audit_id` added. Otherwise print a status the bridge can parse: `{"schema":"nautilus-arm-status-v1","armed":false,"state":"disarmed","detail":"no_arm_record","image_version":"","kill_switch_active":<file exists>,"record":null,"audit_id":"<id>","readback":false}`. Exit 0.

An `arm` running at the same time either read the marks before step 3 (its `issued_at` <= t, so its record is void) or after (its `issued_at` > t, a new arm after the disarm). If that `arm` writes `ARMED` after step 5, the file exists but is void: status `arm_record_voided`. The portal and the tests accept both `arm_record_voided` and `no_arm_record` after a disarm.

### 3.11 Bridge (`recovery/vertex_ibkr_recovery.py`)

- `/nautilus/status`: unchanged mechanism (`docker exec <cid> python -m nautilus.arm_cli status --json`). `is_nautilus_exec` accepts only the `status` form.
- `/nautilus/arm`: keeps the request validation (`ARM_KEYS`, statement, reason, image version). It no longer checks the container itself; it runs the signer `arm` (which refuses `not_running` or `node_unreadable`), timeout 12 s.
- `/nautilus/disarm`: runs the signer `disarm`, timeout 12 s. Works while the node is stopped.
- `signer_run` is the only new subprocess call. Its first statement refuses any argv that `is_signer_argv` does not accept: exactly `SIGNER_PREFIX` (5 items) followed by the arm form (8 items: `arm --by A --reason R --confirm-image-version V --json`, total 13) or the disarm form (6 items: `disarm --by A --reason R --json`, total 11), values checked with the 3.19 rules.
- Result mapping: 3.18.
- `parse_cli_status`: accepts the 10 details (3.5); adds `"expiresAt": _short(record.get("expires_at"), 40)` and `"closeOnly"` when `armed` or `close_only`; `armedAt` = `record.get("issued_at")`, falling back to `record.get("armed_at")` (an old node's v1 record during the host step).
- `VERSION = "1.3.0"`. The module docstring and the arm section comment name the signer as the only writer of the record.
- `install-recovery.sh`: three new payloads `__SIGNER_PY__`, `__SIGNER_COMMON_PY__` and `__SIGNER_TEST_PY__`; precondition `[ -x /usr/bin/openssl ]`; backup of an existing signer into the rollback directory; the staged signer tests run with the host `python3 -I` as root (this runs them on OpenSSL 3.0.2); `install -m 644` the three files to `$H`. The installer never runs `init-key`, `arm` or `disarm`. Its header (lines 3-9, "Never arms or disarms") adds: "It installs the arm signer but never runs it."

### 3.12 Rig script `exec-node/runtime/scripts/nautilus-arm.sh`

- `status`: unchanged (`arm_cli status --json` in the node).
- `disarm [--reason TEXT]`: reason defaults to `Disarmed from the rig command line`. Runs the signer `disarm` over ssh. If that fails, it prints "Host signer disarm failed; disarming inside the node instead." and runs `remote_cli disarm --by ... --reason ... --json` (node mark). The old host fallback (`rm -f .../data/nautilus/ARMED`, the hand-written audit line) and `HOST_ARMED`/`HOST_AUDIT` are removed.
- `arm --reason TEXT`: reads the version from `status` as today; runs the signer `arm` over ssh only through `omp-approve`, with today's Approve text (`Arm the Nautilus node (it may submit live orders). Version <version>. Reason: <reason>`) plus " The arm lasts 7 days."; refuses without `omp-approve` (unchanged).
- Usage text: `arm` notes that arming while armed renews the record for 7 days.
- The ssh user on `quantvps` must be root, because the signer refuses `not_root`. The host step checks it (`ssh quantvps id -u`).

### 3.13 Watchdog (`exec-node/runtime/watchdog/watchdog.py`)

- `WatchdogConfig`: remove `nautilus_armed_path`; add `arm_void_mark_path` (default `./arm-state/watchdog/VOID_BEFORE`, from `NAUTILUS_ARM_WATCHDOG_VOID_PATH`).
- `WatchdogService(..., wall_clock=time.time)`.
- Replace `clear_arm_record_on_kill_switch` with `advance_arm_void_mark_on_kill_switch`: take t before the kill-switch check; while the kill switch exists, raise the watchdog mark to t (an unreadable own mark is replaced); log `arm_void_mark_advanced` once per kill-switch episode and `arm_void_mark_write_failed` on `OSError`.
- `run_check_cycle` calls `maybe_create_kill_switch()` then `advance_arm_void_mark_on_kill_switch()`. A kill switch the watchdog creates is followed by a mark in the same cycle.
- The watchdog never reads or deletes any arm record.

### 3.14 Portal wire and UI

- Contract `packages/api/src/contracts/nautilus-arm.ts`: `NAUTILUS_ARM_DETAILS` adds `arm_record_expired`, `arm_record_voided`, `void_mark_unreadable`, `arm_signature_unchecked`. `NautilusArmStateSchema` adds `expiresAt: isoTime.nullable().optional()` and `closeOnly: z.boolean().optional()`. Optional, so the new web app reads an old bridge. The schema stays strict, so the web app is deployed before the new bridge (section 9). Comment: "Source: the QuantVPS recovery bridge; it runs the host arm signer for arm and disarm and the node arm CLI for status." `packages/api/openapi.json` regenerated.
- Server `packages/api/src/server/nautilus-arm.ts`: `REFUSALS` adds `key_missing`, `void_mark_unreadable`, `void_mark_ahead`, `invalid_image_version` (texts in 3.18). The existing `write_failed` text stays for an old bridge during the host step. `refusalOf`: HTTP 502 `arm_unconfirmed` -> `NautilusArmError("UPSTREAM_ERROR", "The arm record was written, but the node did not confirm it; check the status")`. Password step-up, typed reason, statement and audit rows: unchanged (concept G).
- Model `apps/web/src/components/portal/nautilus-arm-model.ts`: `DETAIL_HINT` adds:
  - `arm_record_expired`: "The 7-day arm ended. Cancels and orders that close or reduce a position still pass; arm again to trade."
  - `arm_record_voided`: "A kill switch or a disarm ended this arm; arm again to trade."
  - `void_mark_unreadable`: "A void mark on the trading host cannot be read; disarm once, then arm again."
  - `arm_signature_unchecked`: "The node could not check the arm signature, so it stays disarmed."
- Armed detail text: `Armed by <armedBy> at <armedAt> · armed until <expiresAt>[: reason]`. Without `expiresAt` (old bridge) the text is as today.
- The Arm button rule is unchanged (no Arm button while armed). Renewal from the portal is disarm then arm; the rig `arm` renews directly (author decision 7).
- Dialog (`nautilus-arm-control.tsx`): "When armed, the node may submit live orders to IBKR. The arm lasts 7 days; after that, only cancels and orders that close or reduce a position pass. It ends earlier if you disarm it, the kill switch is set, or the image version changes. Image version: ...".
- e2e fake (`tests/e2e/helpers/fake-ibkr-recovery.ts`): carries `expiresAt` (`at` + 7 days) when armed, accepts the new details, and reports `arm_record_voided` after a disarm (as the real bridge does).

### 3.15 Go-live send gate (`packages/api/src/server/golive-send-gate.ts`)

The send gate already reads the node status live and refuses unless the badge is `running-armed`. An expired record reads `arm_record_expired`, so the badge is `running-disarmed` and the send is refused. No second expiry check is added.

- `engineText` for badge `running-disarmed` with `arm.detail`: `approved, engine running-disarmed (<detail>) (checked <checkedAt>); the owner arms the node`. Other badges: as today.
- Status language: the new template and the details are checked by `packages/api/src/status-language.test.ts` and `apps/web/src/status-language.test.ts`. The detail name `arm_signature_unchecked` names its state, so no allowlist entry is planned. If either test still flags a string, the PR renames it; it adds no allowlist entry.

### 3.16 `exec-node/exec_node.py`

- `STATE_PATHS` adds `("arm", False)` and `("arm-state", False)`: never copied by `stage`, never pinned by the manifest, moved with the root by `switch` when present.
- `ARM_RECORD_PATHS = ("arm/ARMED", "data/nautilus/ARMED")`. `verify()` check `no_arm_record`: every path absent.
- `signer_audit_digest(root)`: SHA-256 of `arm/arm-audit.log`, None when missing. `snapshot_before` adds `"armSignerAudit"`; `verify(before=...)` adds the check `arm_signer_audit_unchanged`.
- `CONSUMERS` adds `"recovery/vertex_arm_signer.py": "/opt/vertex-ibkr-recovery/vertex_arm_signer.py"`; `REFERENCE_SCAN` adds `/opt/vertex-ibkr-recovery/vertex_arm_signer.py`. The signer holds R as a fixed path, so `switch` and the drift scan must cover it.
- `evaluate_arm` and `arm_status` unchanged.
- Docstring: the arm record lives in `arm/` and only the host signer writes it.

### 3.17 Restart probe (`scripts/exec-restart/engines.ts`, `inflight.ts`)

- `PROBES.nautilusState` becomes `` `${inNautilus("python -m nautilus.arm_gate arm-read --json")} 2>/dev/null || ${inNautilus(LEGACY_ARM_READ)}` ``. `LEGACY_ARM_READ` is today's `python -c '...g._read_record()...g._kill_switch_active()...'` string. It runs only against a node image without `arm-read`: the first restart of the host step. Comment: "remove LEGACY_ARM_READ after the PR 3 host step (follow-up card, section 10)". On a new node a failing `arm-read` falls through to the legacy read, which fails (`_read_record` is gone), so the check is blocked (fail closed).
- `inflight.ts` `ArmStatusSchema`: schema literal stays `vertex-exec-arm-read-v1`; adds `detail: z.string().max(40).optional()` and `expires_at: z.string().max(40).nullable().optional()`. `checkEngineState` note: `node ARMED until <expires_at>, kill switch off` or `node disarmed (<detail>), kill switch on|off`. It never blocks on the arm state (unchanged).
- The probe stays read-only: `arm-read` calls `status()`. The registry test's regex still holds (no `arm_cli`, no `status(`).

### 3.18 Error codes: signer, bridge and portal

| Signer code | Exit | Commands | Bridge reply | Portal message |
| --- | --- | --- | --- | --- |
| `invalid_actor` | 2 | arm, disarm | 409 | existing: "The node refused the operator id" |
| `invalid_reason` | 2 | arm, disarm | 409 | existing: "The node refused the reason" |
| `invalid_image_version` | 2 | arm | 409 | new: "The image version is not valid; reload the status and try again" |
| `not_root` | 2 | all | 502 `cli_failed` (host misconfiguration) | upstream error |
| `busy` | 2 | arm, init-key | 409 | existing: "Another arm or disarm is running; try again in a few seconds" |
| `key_missing` | 2 | arm, `init-key --rotate` | 409 | new: "The arm signing key is not set up on the trading host; nothing was changed" |
| `key_exists` | 2 | init-key | — (not reachable from the bridge) | — |
| `kill_switch_active` | 2 | arm | 409 | existing |
| `not_running` | 2 | arm | 409 | existing |
| `node_unreadable` | 2 | arm | 409 | existing |
| `version_mismatch` | 2 | arm | 409 | existing |
| `void_mark_unreadable` | 2 | arm | 409 | new: "A void mark on the trading host cannot be read; disarm once, then arm again" |
| `void_mark_ahead` | 2 | arm | 409 | new: "A void mark is a few seconds ahead of the host clock; try again in a few seconds" |
| `sign_failed`, `key_mismatch`, `write_failed`, `deadline` | 3 | arm, init-key, disarm (`write_failed`) | 502 `cli_failed`, detail "the arm signer failed (<code>)" | upstream error |
| `readback_failed` | 4 | arm | 502 `arm_unconfirmed` | "The arm record was written, but the node did not confirm it; check the status" |
| (exit 0) | 0 | arm, disarm | 200 `vertex-nautilus-arm-result-v1` | — |
| (timeout) | — | arm, disarm | 504 `cli_timeout` | existing |
| (refused argv, spawn error, output > 64 KiB) | — | arm, disarm | 502 `cli_failed` | upstream error |

`SIGNER_REFUSALS` in the bridge is exactly the set of codes with bridge reply 409. The portal `REFUSALS` holds a text for each of them.

### 3.19 Field rules by layer

| Field | Rule (bridge request, `is_signer_argv`, signer CLI, payload) | Node `arm_cli disarm` |
| --- | --- | --- |
| actor / `armed_by` | `^[A-Za-z0-9_.@][A-Za-z0-9_.@-]{0,63}$` | existing `ACTOR_RE` (`[A-Za-z0-9_.@-]{1,64}`); the node never writes a record |
| reason, arm | 10-280 characters, one line, no control character, no leading or trailing space, not starting with `-` | — |
| reason, disarm | 1-280 characters, same character rules | whitespace collapsed, cut to 280 |
| image version | `^[A-Za-z0-9][A-Za-z0-9._+:-]{0,63}$` (equal to the bridge `IMAGE_VERSION_RE`) | — |

One rule for every layer that leads to a record. The "not starting with `-`" rule keeps a value from being read as a command-line option.

## 4 Risks and failure modes

| Risk or failure | Effect | Mitigation |
| --- | --- | --- |
| The arm ends after 7 days while positions are open | `arm_record_expired`: new risk refused; protective closes and cancels pass; daemons still start after a restart | Portal shows "armed until"; renewal by `arm` while armed; pre-expiry alert is a follow-up card (section 10) |
| `openssl` missing, slow or broken in the node image | `arm_signature_unchecked`: DISARMED; protection refused; health `degraded` when protection is enabled | Host step checks `openssl` in the image before the rebuild (section 9); 1 s timeout; 10 s back-off; 3 start attempts; tests for missing, timeout and odd output |
| `/health` slow because of verification | A probe failure would count toward unhealthy | 1 s timeout under the 2 s probe; a fault is kept for 10 s, so at most one slow call per 10 s; `openssl` runs outside the gate lock |
| A void mark becomes unreadable or holds a later time | DISARMED (`void_mark_unreadable`); protection refused; the signer refuses to arm | Signer `disarm` repairs it; the node repairs its own mark in `observe()`; the watchdog replaces its own |
| Node degraded with protection enabled but disarmed | If the watchdog restart setting is on, the watchdog may restart the node repeatedly | Each restart retries the start check; the owner arms, disarms protection, or repairs the fault. Same as today's degraded rule |
| A kill switch removed before anything observed it | The record could arm again | Observers: node health every 10 s, heartbeat, every order check; the watchdog every 30 s; the node and the watchdog observe right after they create a kill switch. Residual window: a kill switch made by hand on the host and removed within about 10 s while the watchdog is down. Host-side stops use the signer `disarm`, which voids at once; the host-step runbook text in `recovery/README.md` says so (7.3) |
| A container process writes unexpected files | It cannot write `R/arm` or read the key. The node can only raise its own mark; the watchdog can raise or replace its own mark and delete the kill switch (as today) | A record voided only by the watchdog mark could be revived by the watchdog deleting its own mark and the kill switch; the node mark covers this whenever the node observed the kill switch |
| Mark directory missing or not writable by uid 10001 | Missing directory: DISARMED (`void_mark_unreadable`). Not writable: the mark write fails; logged | Host step creates the directories and lock files; the gate still reports the kill switch |
| Signer exceeds the bridge timeout | 504 to the portal | `arm` deadline 11 s and `disarm` deadline 10 s < bridge 12 s < Caddy 15 s. `disarm` raises the host mark first, before any wait; nothing after the `arm` deadline writes |
| Arm and disarm at the same time | The order of effects | `disarm` takes no signer lock; mark writes are raise-only under each mark's lock; an `arm` that read the marks before the disarm is void (3.10) |
| Clock change on the host | A backwards jump: new records read `invalid_arm_record` until the clock passes `issued_at`, and marks may read as more than 2 s ahead (`void_mark_unreadable`). A forward jump ends an arm early | All writers share one kernel clock; host step checks `timedatectl show -p NTPSynchronized` is `yes`; the gate rejects lifetimes over 7 days whatever the clock; signer `disarm` repairs marks |
| Private key lost or exposed | No new arm possible / records from another holder | `init-key --rotate` (deletes the record; the owner arms again); no key backup by owner decision |
| market-watch-bot order bridge reads the gate with old paths | Its check reads DISARMED until its follow-up card lands; go-live sends refused | Author decision 4 (fail closed); follow-up card must land before the host step |
| Rollout order | An old web app rejects `expiresAt`; an old bridge rejects new details | Web deploys first; the node stays DISARMED in every intermediate state; disarm works in every state |
| Legacy probe fallback left in place | Extra code in the restart probe | Comment and follow-up card to remove it after the host step |
| Image rebuild without a new arm | Node starts DISARMED (`image_version_changed`, then `arm_record_voided`) | Same as today: an upgrade needs a new arm |
| Same-image restart | The arm survives until its expiry | Unchanged from today; the record is time-bound |

## 5 Deviations from concept

1. Openssl input (concept D). Measured: stdin does not work with `-rawin` and Ed25519 (2.4). The gate and the signer write the message, the signature and (gate) the public key to 0600 files in a private temporary directory.
2. One more status detail, `arm_signature_unchecked` (concept F lists three). A missing public key or a failing `openssl` is a different cause from a bad record, and the portal shows its own hint.
3. Detail precedence (concept F lists "no kill switch" last). The record checks keep that order, but the reported detail is `kill_switch_active` whenever the kill switch exists, even without a record, as today.
4. Node mark trigger (concept E: "at start" for a changed image version). The node writes the mark on every `observe()` call, for any record that decodes, while the kill switch exists or the version differs. This also voids a record during a verification fault or after expiry.
5. `arm` raises the host mark to `issued_at - 1` after it writes the record (not in concept C). Only the newest record can be valid, so a restored older record is void even without a disarm between two arms.
6. The signer `disarm` replaces unreadable node and watchdog marks with t (concept E: a writer never removes another writer's mark). It raises the host mark to t first, so no record becomes valid by this, and arming is no longer blocked by a broken mark.
7. No record or mark ahead of the clock (concept C picks `issued_at` later than every mark; concept F allows 60 s). The signer waits up to 2 s until t is after every mark, then issues `issued_at = t`; every mark writer writes t; a mark more than 2 s ahead is unreadable; check 8 is `issued_at <= now`.
8. `disarm` takes no signer lock and raises the host mark first (concept C: `arm` takes a lock).
9. Bridge disarm no longer needs a running node; bridge arm leaves the container check to the signer.
10. Expiry blocks only risk-adding orders (author decision 1; concept F treats expiry as DISARMED).
11. Restart probe: `arm-read` replaces the probe's use of private gate methods, with a temporary legacy fallback for the first restart of the host step.

## 6 Decided questions

1. Portal renewal: no "Renew" button. Renewal is `arm` while armed from the rig, or disarm then arm from the portal (author decision 7).
2. Expiry alert: not in this PR; follow-up card (section 10). After expiry, protection keeps working (author decision 1), so the alert is a convenience, not a safety need.

## 7 Per-file change list

### 7.1 Consumer matrix (fixed input 6 and consumers found in the code)

| Consumer | Change |
| --- | --- |
| `exec-node/runtime/nautilus/arm_gate.py` | v2 verification, void marks, status/observe split, `close_only`, derived paths, `arm-read`; arm writer removed (3.5, 3.6, 3.8) |
| `exec-node/runtime/nautilus/arm_record_common.py` (new) and its copies in `exec-node/runtime/watchdog/` and `recovery/` | shared mark, time and key-ID functions (3.4) |
| `exec-node/runtime/nautilus/arm_cli.py` | `arm` removed; `status` pure; `disarm` raises node mark (3.7) |
| `exec-node/runtime/scripts/nautilus-arm.sh` | arm and disarm through the signer over ssh; arm still only behind `omp-approve` (3.12) |
| `exec-node/runtime/watchdog/watchdog.py` | record delete replaced by watchdog void mark (3.13) |
| bridge routes `/nautilus/arm`, `/nautilus/disarm` in `recovery/vertex_ibkr_recovery.py` | signer instead of `docker exec arm_cli arm\|disarm` (3.11) |
| `packages/api/src/server/nautilus-arm.ts` | new refusal texts, `arm_unconfirmed` (3.14) |
| web arm control (`nautilus-arm-model.ts`, `nautilus-arm-control.tsx`, contract) | details, `expiresAt`, `closeOnly`, "armed until", dialog text (3.14) |
| `packages/api/src/server/golive-send-gate.ts` | detail in engine text (3.15) |
| `status/collect.py` | no change: it reads only `data/KILL_SWITCH` and the kill flag in `health.json`; guard test added (8.1) |
| `exec-node/exec_node.py` | state paths, `no_arm_record` paths, signer audit digest, `CONSUMERS`, `REFERENCE_SCAN` (3.16) |
| `exec-node/runtime/scripts/lib.sh` | no change: it holds no arm path; `kill_switch_file` resolves `data/KILL_SWITCH`, which stays; byte-equal to the frozen file |
| restart probe `scripts/exec-restart/engines.ts` (+ `inflight.ts`) | `arm-read` with legacy fallback; schema adds detail and expiry (3.17) |
| `exec-node/runtime/nautilus/run_live.py` (found) | start check with retries, daemon start rule, heartbeat, health, synthetic-stop kill switch (3.9) |
| frozen `nautilus/ibkr_staged_protection.py`, `nautilus/ibkr_synthetic_stops.py` (found) | no change: they call only `place_order` and `cancel_order` (3.6) |
| `exec-node/runtime/docker-compose.yml` (found) | mounts, env, comment (3.3) |
| `recovery/install-recovery.sh`, `recovery/README.md`, `recovery/SCHEMA.md` (found) | installs and tests the signer; docs (3.11, 7.3) |
| `exec-node/runtime/scripts/nautilus_health_alert.py` (found) | no change: it reads only `arm.state` from `health.json`, whose shape is unchanged |
| `exec-node/runtime/scripts/healthcheck.sh` (found) | no change: it reads only the kill switch via `kill_switch_file` |
| `exec-node/systemd/vertex-nautilus-node.service` (found) | Description: `owner arm gate arm/ARMED, signed by the host signer` |
| `exec-node/README.md` (found) | arm-record paragraph, owned-overlay exceptions, `verify` check list (7.3) |
| `scripts/ci/json-data-allowlist.ts` (found) | delete the `nautilus-arm.sh` entry (`HOST_AUDIT` is gone); no entry added |
| `docs/exec-safe-restart.md`, `docs/vertex-rebuild/quantvps-status-endpoint.md`, `docs/vertex-orders.md`, `docs/vertex-rebuild/golive-draft-queue.md` (found) | text updates (7.3) |
| `tests/e2e/helpers/fake-ibkr-recovery.ts`, `tests/e2e/nautilus-arm.spec.ts` (found) | `expiresAt`, `arm_record_voided` after disarm, new texts (3.14) |
| market-watch-bot `market_watch/vertex_v3.py` (other repository, found) | not in this PR. Until changed, its gate reads DISARMED (author decision 4). Follow-up card (section 10) must land before the host step |

### 7.2 Phases

Each phase ends with its commands green; the next phase starts only then.

1. Shared module and signer: `arm_record_common.py` (three copies), `recovery/vertex_arm_signer.py`, `recovery/test_vertex_arm_signer.py`, `recovery/python-recovery.test.ts`. Commands: `cd infra/quant-vps/recovery && python3 -B -I -W ignore test_vertex_arm_signer.py`.
2. Node: `arm_gate.py`, `arm_cli.py`, `run_live.py`, `watchdog.py`, `fixtures/arm_record.py`, `test_arm_record.py`, `test_arm_killswitch.py`, order-policy test edits, `test_exec_node.py` digests and guards. Commands: the exec-node lines in 8.0.
3. Compose, `exec_node.py`, `compose-invariants.test.ts`, systemd unit, exec-node README. Commands: exec-node lines in 8.0 and `pnpm exec vitest run infra/quant-vps/exec-node`.
4. Bridge, installer, recovery README and SCHEMA, `test_vertex_ibkr_recovery.py`. Commands: recovery lines in 8.0 and `pnpm exec vitest run infra/quant-vps/recovery`.
5. Contract, OpenAPI, server, web, send gate, restart probe, e2e fake, docs, json-data allowlist. Commands: the remaining lines in 8.0.

### 7.3 Files

`exec-node/runtime/nautilus/arm_record_common.py` (new; byte-equal copies in `exec-node/runtime/watchdog/` and `recovery/`):

```python
CLOCK_SKEW_SECONDS = 2
UTC_RE: re.Pattern[str]
ED25519_SPKI_PREFIX = bytes.fromhex("302a300506032b6570032100")
def format_utc(seconds: int) -> str: ...
def parse_utc(text: object) -> int | None: ...
def public_key_id(pem: bytes) -> str | None: ...
def read_void_mark(path: Path | None, now: int) -> tuple[int | None, bool]: ...
def raise_void_mark(path: Path, value: int, *, now: int,
                    owner: tuple[int, int] | None = None, lock_timeout: float = 2.0) -> bool: ...
def kill_switch_present(path: Path | None) -> bool: ...
```

It builds on the existing patterns in `arm_gate.py` (`_reservations_lock` for the polling `flock`, `_write_document` for the atomic write) but does not import `arm_gate`.

`exec-node/runtime/nautilus/arm_gate.py`:

- Module docstring: rules for the v2 record (signed by the host signer, 7-day lifetime, close-only after expiry, void marks; the node cannot write a record).
- New imports: `base64`, `shutil`, `subprocess`, `tempfile`, `from nautilus import arm_record_common as common`.
- Constants: `ARM_RECORD_SCHEMA = "nautilus-arm-record-v2"`, `SIGNING_CONTEXT = b"vertex-nautilus-arm-record-v2\n"`, `MAX_LIFETIME_SECONDS = 604800`, `VERIFY_TIMEOUT_SECONDS = 1.0`, `VERIFY_RETRY_SECONDS = 10.0`, `RECORD_MAX_BYTES = 16384`, `PAYLOAD_MAX_BYTES = 4096`, `PUBLIC_KEY_MAX_BYTES = 4096`, `NODE_MARK_LOCK_SECONDS = 0.5`, `UUID4_RE`, `RISK_REDUCING_ALLOWANCES`, `DETAIL_EXPIRED = "arm_record_expired"`, `DETAIL_VOIDED = "arm_record_voided"`, `DETAIL_VOID_MARK_UNREADABLE = "void_mark_unreadable"`, `DETAIL_SIGNATURE_UNCHECKED = "arm_signature_unchecked"`.
- New functions: `decode_record(raw: bytes) -> ArmRecord | None`; `parse_payload(payload: bytes) -> dict[str, str] | None`; `verify_signature(openssl: str | None, public_key: bytes, message: bytes, signature: bytes, timeout: float) -> bool | None`; `current_observe() -> ArmStatus`; `arm_read(env: Mapping[str, str] | None = None) -> dict[str, Any]`.
- New dataclasses: `ArmRecord(raw, key_id, payload, signature)`; `_Evaluation(record_detail, payload, expired, kill_switch, node_mark, node_mark_ok, decoded_issued_at, decoded_image_version)`.
- `ArmGate.__init__(self, armed_path, image_version, *, kill_switch_path=None, audit_path=None, public_key_path=None, host_void_path=None, node_void_path=None, watchdog_void_path=None, openssl=<which>, verify_timeout=VERIFY_TIMEOUT_SECONDS, clock=time.time)`; derived paths (3.8).
- `ArmGate._evaluate`, `_verified_signature`, `retry_verify_now`, `status`, `observe`, `require_armed(..., allow_expired=False)`, `disarm`; `ArmStatus.close_only`; `place_order` and `cancel_order` (3.6).
- `gate_from_env` (3.8). `main()` adds `arm-read`.
- `preview_order` docstring: "Reading the arm state is the same pure read as `arm_cli status`."
- Removed items: 3.5 "Removed".

`exec-node/runtime/nautilus/arm_cli.py`: 3.7. `exec-node/runtime/nautilus/run_live.py`: 3.9.

`exec-node/runtime/watchdog/watchdog.py`: 3.13. Method body:

```python
def advance_arm_void_mark_on_kill_switch(self) -> None:
    observed = int(self.wall_clock())          # taken before the kill-switch check
    if not kill_switch_present(self.config.kill_switch_path):
        self._void_mark_episode = False
        return
    try:
        written = raise_void_mark(self.config.arm_void_mark_path, observed, now=observed)
    except OSError as exc:
        self.log_event({"event": "arm_void_mark_write_failed", "detail": safe_detail(exc)})
        return
    if written and not self._void_mark_episode:
        self._void_mark_episode = True
        self.log_event({"event": "arm_void_mark_advanced", "void_before": format_utc(observed)})
```

`exec-node/runtime/scripts/nautilus-arm.sh`: 3.12. Helpers:

```bash
SIGNER='/usr/bin/python3 -I -W ignore /opt/vertex-ibkr-recovery/vertex_arm_signer.py'
signer_cmd() { local args=""; local arg; for arg in "$@"; do args+=" $(printf '%q' "${arg}")"; done; printf '%s%s' "${SIGNER}" "${args}"; }
# disarm: ssh "${HOST}" "$(signer_cmd disarm --by "${ACTOR}" --reason "${reason}" --json)"
# arm:    remote="$(signer_cmd arm --by "${ACTOR}" --reason "${reason}" --confirm-image-version "${version}" --json)"
#         exact="ssh ${HOST} $(printf '%q' "${remote}")"   # shown and run by omp-approve
```

`exec-node/runtime/docker-compose.yml`: 3.3.

`exec-node/exec_node.py`: 3.16.

`exec-node/systemd/vertex-nautilus-node.service`: line 2 `Description=Vertex Nautilus node: always on, starts DISARMED (owner arm gate arm/ARMED, signed by the host signer)`.

`exec-node/README.md`:

- Line 15 (documented exceptions): add `nautilus/arm_cli.py` (arm command removed) and change the `nautilus-arm.sh` entry from "differs only in the root path" to "runs the host signer for arm and disarm".
- Line 17: remove the claim that `nautilus-arm.sh` differs only in the root path.
- Line 19 (arm-record paragraph): the v2 record in `arm/`, the 7-day lifetime and close-only state, the three marks, the signer as only writer.
- Line 63 (`verify` checks): add `no_arm_record` for both paths and `arm_signer_audit_unchanged`.
- Runtime table: `arm_cli` without `arm`.

`exec-node/test_exec_node.py`:

- `OwnedRuntimeTests`: move `nautilus/arm_cli.py` from `unchanged` to `safety_fix`; move `infra/quant-vps/exec-node/runtime/scripts/nautilus-arm.sh` from `path_changed` to `safety_fix`; new digests for `nautilus/arm_gate.py`, `nautilus/arm_cli.py`, `nautilus/arm_record_common.py`, `watchdog/watchdog.py`, `watchdog/arm_record_common.py`, `infra/quant-vps/exec-node/runtime/scripts/nautilus-arm.sh` (`safety_fix`) and `nautilus/run_live.py`, `docker-compose.yml` (`signal_removal`). Comment block: "signed arm record, PR 3 design". Line 108's assertion on `nautilus_armed_path` checks `arm_void_mark_path`.
- `PlanTests.test_tool_never_arms_or_orders`: the forbidden list replaces `'"arm",'` with `'"nautilus.arm_cli", "arm"'` and `'"arm", "--by"'` (the new `("arm", False)` state path contains `"arm",`).
- New tests in 8.1.

`exec-node/fixtures/arm_record.py` (new, test support; the `fixtures/` folder makes `scripts/ci/json-data.ts` treat it as test support; outside `runtime/`, so not part of the owned overlay). Sets `sys.dont_write_bytecode = True`; imports `vertex_arm_signer` and `arm_record_common` from `../recovery`.

```python
OPENSSL: str                     # shutil.which("openssl"); import raises SystemExit if missing
class ArmFixture:
    KEYS: ClassVar[...]          # one key pair per test class: ArmFixture.setup_class_keys() in setUpClass
    def __init__(self, root: Path, image_version: str, *, clock: Callable[[], float] = time.time) -> None
        # one fixture per test case, created in setUp. Creates root/arm, root/arm-state/node,
        # root/arm-state/watchdog, root/data, root/data/nautilus; copies the class public key to
        # root/arm/arm-signing-public.pem
    def gate(self, **overrides) -> arm_gate.ArmGate
        # defaults: armed_path=root/arm/ARMED, audit_path=root/data/nautilus/arm-audit.jsonl,
        # kill_switch_path=root/data/KILL_SWITCH, the three mark paths, clock; any can be overridden
    def sign(self, *, issued_at: int | None = None, expires_at: int | None = None,
             image_version: str | None = None, armed_by: str = "owner-test",
             reason: str = "fixture arm for tests", payload_overrides: dict | None = None,
             raw_payload: bytes | None = None, key: Path | None = None,
             context: bytes = SIGNING_CONTEXT) -> bytes
        # issued_at default: int(clock()); expires_at: issued_at + 604800. A test that arms again after a
        # disarm or observe() in the same second first advances the injected clock by 1 s (signer rule, 3.10)
        # raw_payload replaces the payload bytes (duplicate or missing keys)
    def write(self, record: bytes) -> None
    def arm(self, **kwargs) -> bytes   # sign + write
    def other_key(self) -> Path
    def env(self, *, with_record: bool = True) -> dict[str, str]
        # NAUTILUS_ARMED_PATH, the key and mark paths, KILL_SWITCH_PATH, NAUTILUS_ARM_AUDIT_PATH
```

`exec-node/test_arm_record.py` (new): 8.1. Sets `sys.dont_write_bytecode = True`.

`exec-node/test_arm_killswitch.py`: rewritten for the watchdog (8.1). `ArmRaceTest` is deleted: the node no longer arms.

`exec-node/test_order_policy.py`, `exec-node/test_order_policy_v3.py`: replace each `gate.arm(...)` with `self.fixture.arm()` and build gates with `self.fixture.gate(kill_switch_path=..., audit_path=...)` where the test sets its own paths; replace `"NAUTILUS_ARMED_PATH": ...` env entries with `self.fixture.env()`. Assertion changes:

- `test_order_policy.py:1132`: after `gate.disarm`, expect `arm_record_voided` (was `no_arm_record`).
- `test_order_policy_v3.py:2956`: `engine_detail` `arm_record_voided`.
- `test_order_policy_v3.py:3002-3010` (`test_every_disarmed_state_names_engine_disarmed`): call `self.gate.observe()` while the kill switch exists, then remove it and expect `arm_record_voided`.
- `test_order_policy_v3.py:3451`: `self.fixture.env(with_record=False)` (key set, no `ARMED`).
- `test_order_policy_v3.py:3483-3486`: a second `ArmFixture(root2, "img-cli")` with its own `arm()` and `env()`.
- New: `test_expired_record_allows_close_and_refuses_open` and `test_expired_record_allows_cancel`.

`exec-node/python-safety.test.ts`: add suite `test_arm_record.py`; add `ArmStateTests` and `VerifyLogicTests` to the `test_exec_node.py` arguments; update the header comment.

`exec-node/compose-invariants.test.ts`: expected mounts (3.3); new test "mounts the arm directory read-only into the node only".

`recovery/vertex_arm_signer.py` (new): 3.10. Module interface:

```python
@dataclass(frozen=True)
class Paths:
    key_dir: Path; private_key: Path; arm_dir: Path; record: Path; public_key: Path
    host_void: Path; audit: Path; node_void: Path; watchdog_void: Path
    kill_switch: Path; legacy_record: Path; lock: Path
    mark_owner: tuple[int, int]          # (10001, 10001) on the host
    key_owner_uid: int                   # 0 on the host; os.getuid() in tests

@dataclass(frozen=True)
class Context:
    paths: Paths; docker: Callable[[list[str], float], tuple[int, str]]; openssl: str
    clock: Callable[[], float]; euid: Callable[[], int]; started: float

DEFAULT_PATHS: Paths
DOCKER = "/usr/bin/docker"
OPENSSL = "/usr/bin/openssl"
ARM_DEADLINE_SECONDS = 11.0
DISARM_DEADLINE_SECONDS = 10.0
SIGNER_LOCK_WAIT_SECONDS = 5.0
MARK_LOCK_WAIT_SECONDS = 2.0
ARM_MARK_WAIT_SECONDS = 2.0
LIFETIME_SECONDS = 604800
SIGNING_CONTEXT = b"vertex-nautilus-arm-record-v2\n"

def main(argv: list[str] | None = None, *, paths: Paths = DEFAULT_PATHS,
         docker=run_docker, openssl: str = OPENSSL, clock=time.time, euid=os.geteuid) -> int: ...
def cmd_init_key(args: argparse.Namespace, ctx: Context) -> tuple[int, dict]: ...
def cmd_arm(args: argparse.Namespace, ctx: Context) -> tuple[int, dict]: ...
def cmd_disarm(args: argparse.Namespace, ctx: Context) -> tuple[int, dict]: ...
def build_payload(*, record_id: str, issued_at: int, armed_by: str, reason: str,
                  image_version: str, audit_id: str) -> bytes: ...
def build_record(key_id: str, payload: bytes, signature: bytes) -> bytes: ...
def openssl_genpkey(openssl: str, out: Path, timeout: float) -> None: ...
def openssl_pubout(openssl: str, key: Path, timeout: float) -> bytes: ...
def sign(openssl: str, private_key: Path, message: bytes, timeout: float) -> bytes: ...
def verify(openssl: str, public_key: Path, message: bytes, signature: bytes, timeout: float) -> bool | None: ...
def find_node(docker, timeout: float) -> str: ...    # any exception from docker -> SignerError("node_unreadable")
def node_status(docker, cid: str, timeout: float) -> dict: ...
def run_docker(argv: list[str], timeout: float) -> tuple[int, str]: ...  # first statement: fixed-form guard, then raise
def write_atomic(path: Path, data: bytes, mode: int, owner: tuple[int, int] | None = None) -> None: ...
def append_audit(path: Path, event: dict) -> None: ...
class SignerError(Exception): code: str; detail: str; exit_code: int
```

`recovery/test_vertex_arm_signer.py` (new): 8.2. `recovery/python-recovery.test.ts`: second `describe` for `test_vertex_arm_signer.py` (flags `-B -I -W ignore`, `^OK$` check).

`recovery/vertex_ibkr_recovery.py`: 3.11. Constants and helpers:

```python
SIGNER = "/opt/vertex-ibkr-recovery/vertex_arm_signer.py"
SIGNER_PREFIX = ("/usr/bin/python3", "-I", "-W", "ignore", SIGNER)
SIGNER_ENV = {"PATH": "/usr/sbin:/usr/bin:/sbin:/bin", "LANG": "C.UTF-8"}
SIGNER_REFUSALS = ("invalid_actor", "invalid_reason", "invalid_image_version", "busy", "key_missing",
                   "kill_switch_active", "not_running", "node_unreadable", "version_mismatch",
                   "void_mark_unreadable", "void_mark_ahead")
ARM_DETAILS = ("armed", "no_arm_record", "invalid_arm_record", "image_version_changed", "kill_switch_active",
               "arm_record_expired", "arm_record_voided", "void_mark_unreadable", "arm_signature_unchecked")
def signer_argv(command: list[str]) -> list[str]: ...
def is_signer_argv(argv: list[str]) -> bool: ...
def signer_run(argv: list[str], timeout: float) -> tuple[int, str]: ...
    # first statement: if not is_signer_argv(argv): raise DockerError("signer command refused")
    # subprocess.run(argv, shell=False, stdin=DEVNULL, stdout=<temp file>, stderr=DEVNULL,
    #                env=dict(SIGNER_ENV), timeout=timeout, check=False, close_fds=True); stdout max 64 KiB
```

`NautilusArm.__init__(self, docker=docker_run, cli=nautilus_cli_run, signer=signer_run, clock=time.time, log=None)`. `parse_cli_error(text, allowed)` takes the allowed code list. The safety scan allows exactly four subprocess calls: `("Popen","spawn_script")`, `("run","docker_run")`, `("run","nautilus_cli_run")`, `("run","signer_run")`.

`recovery/test_vertex_ibkr_recovery.py`: 8.3.

`recovery/install-recovery.sh`: 3.11. `recovery/README.md`: route behaviour, the signer, the Deploy section lists the three new payloads, and a "Host-side stop" paragraph: "To stop the node from the host, run the signer `disarm`; it voids the record at once." `recovery/SCHEMA.md`: the new details, `expiresAt`, `closeOnly`, the error map (3.18).

The rig-side deployer is outside this repository. Its change: base64-encode `recovery/vertex_arm_signer.py`, `recovery/arm_record_common.py` and `recovery/test_vertex_arm_signer.py` and substitute them for `__SIGNER_PY__`, `__SIGNER_COMMON_PY__` and `__SIGNER_TEST_PY__`, as it does for `__SERVICE_PY__`. This lands with the follow-up card in section 10 before the host step. Without it, `install-recovery.sh` fails its payload decode and installs nothing.

`status/test_collect.py`: guard test (8.1). `status/collect.py`: no change.

`packages/api/src/contracts/nautilus-arm.ts`, `packages/api/openapi.json`, `packages/api/src/server/nautilus-arm.ts`, `packages/api/src/nautilus-arm.test.ts`: 3.14, 8.4.

`packages/api/src/server/golive-send-gate.ts`, `packages/api/src/golive-send-gate.test.ts`: 3.15, 8.4.

`apps/web/src/components/portal/nautilus-arm-model.ts`, `nautilus-arm-control.tsx`, `nautilus-arm-control.test.tsx`: 3.14, 8.4.

`scripts/exec-restart/engines.ts`, `inflight.ts`, `inflight.test.ts`, `run.test.ts`: 3.17, 8.4.

`scripts/ci/json-data-allowlist.ts`: delete the `infra/quant-vps/exec-node/runtime/scripts/nautilus-arm.sh` entry (line 380). The signer audit is `arm-audit.log`, so no new JSON-data name is added.

`tests/e2e/helpers/fake-ibkr-recovery.ts`, `tests/e2e/nautilus-arm.spec.ts`: 3.14.

Docs:

- `docs/exec-safe-restart.md:24`: the probe runs `arm_gate arm-read` (a pure read); `arm_cli status` no longer deletes a record.
- `docs/vertex-rebuild/quantvps-status-endpoint.md:323`: the arm record path is `arm/ARMED`, written only by the host signer.
- `docs/vertex-orders.md:139` and `docs/vertex-rebuild/golive-draft-queue.md:21`: the order bridge's gate needs the `arm/` paths (market-watch-bot card).

Wording rule for every public text in the PR (code comments, test names, commit messages, PR body): describe the new behaviour ("signed arm record", "7-day lifetime", "void marks"). Mention the old behaviour only where a sentence names what the new behaviour replaces.

## 8 Test plan

### 8.0 Mechanism and commands

- Exec-node and bridge tests stay standard-library `unittest` run with `python3 -B -I -W ignore`. They sign and verify with the real `openssl` binary through the same functions the code uses.
- `openssl` is required, not optional. `fixtures/arm_record.py` and `test_vertex_arm_signer.py` resolve `shutil.which("openssl")` at import and raise `SystemExit("openssl binary required for the arm record tests")` when it is missing. Reason: the vitest runners require a bare `OK` line; `unittest` prints `OK (skipped=N)` for skips, and a skip would hide the main check.
- CI: `openssl` is expected on the `ubuntu-26.04` runners; the tests exit with `SystemExit` if it is missing, so the PR CI run confirms it. On the host, `install-recovery.sh` runs the signer tests with host Python 3.10 and OpenSSL 3.0.2, as root.
- The signer tests pass both as root and as a normal user. Write failures are simulated with `mock.patch.object(signer, "write_atomic" | "raise_void_mark", side_effect=OSError(...))`, never with `chmod`.
- Keys are generated once per test class in temporary directories. No key file is committed.
- Fakes: small `#!/bin/sh` scripts passed as `openssl=` (sleep 10; exit 0 with no output; exit 3) and a path that does not exist. A counting wrapper (`echo x >> <count file>; exec <real openssl> "$@"`) counts processes.
- Time: `clock=` injected into `ArmGate`, the signer `main`, and `WatchdogService(wall_clock=...)`.
- Docker: the signer takes `docker=` (a fake that answers `ps` and `exec ... status`); the bridge takes `signer=`.

Commands:

```text
cd infra/quant-vps/exec-node && python3 -B -I -W ignore test_arm_record.py && python3 -B -I -W ignore test_arm_killswitch.py \
  && python3 -B -I -W ignore test_order_policy.py && python3 -B -I -W ignore test_order_policy_v3.py \
  && python3 -B -I -W ignore test_exec_node.py OwnedRuntimeTests ManifestTests HostConfigTests HttpJsonRedirectTest \
     ArmStateTests VerifyLogicTests PlanTests RunLiveArmTests RigScriptTests
cd infra/quant-vps/recovery && python3 -B -I -W ignore test_vertex_arm_signer.py && python3 -B -I -W ignore test_vertex_ibkr_recovery.py
cd infra/quant-vps/status && python3 -B -I -W ignore test_collect.py
pnpm exec vitest run infra/quant-vps/exec-node infra/quant-vps/recovery packages/api/src/nautilus-arm.test.ts \
  packages/api/src/golive-send-gate.test.ts packages/api/src/status-language.test.ts apps/web/src/status-language.test.ts \
  apps/web/src/components/portal/nautilus-arm-control.test.tsx scripts/exec-restart
bun run test:json-data
bun run openapi:check
```

### 8.1 Exec-node tests

`exec-node/test_arm_record.py` (gate tests; the watchdog tests are in `test_arm_killswitch.py`):

`RecordFormatTest`

- `test_signer_record_verifies_in_gate`: a record from `vertex_arm_signer.build_record` arms a gate with the same image version.
- `test_envelope_layout`: one line plus LF; keys exactly `key_id`, `payload`, `schema`, `signature` in sorted order with no spaces; `schema` v2; `key_id` equals the first 16 hex of SHA-256 of the DER key (from `openssl pkey -outform DER`); signature 64 bytes.
- `test_message_is_context_plus_payload`: `openssl pkeyutl -verify` over `b"vertex-nautilus-arm-record-v2\n" + payload` succeeds; over the payload alone it fails.
- `test_payload_has_exactly_seven_keys`: an extra key, a missing key and a duplicate key (each signed, via `raw_payload`) give `invalid_arm_record`.
- `test_common_module_copies_are_equal`: SHA-256 of the three `arm_record_common.py` files is equal.

`SignatureTest`

- `test_changed_payload_byte_is_invalid`, `test_changed_signature_byte_is_invalid`.
- `test_record_from_other_key_is_invalid`: key_id mismatch, no `openssl` process (counter 0).
- `test_other_key_with_copied_key_id_is_invalid`.
- `test_signature_without_context_is_invalid` (fixture `context=b""`).
- `test_bad_base64_and_short_signature_are_invalid`; `test_oversize_record_is_invalid` (16385 bytes).
- `test_public_key_missing_is_signature_unchecked`, `test_public_key_not_ed25519_is_signature_unchecked`.

`LifetimeTest`

- `test_expired_at_expires_at`: clock = `expires_at`: `arm_record_expired`, `close_only` True, `armed` False; clock = `expires_at - 1`: `armed`.
- `test_lifetime_over_seven_days_is_invalid` (604801 invalid, 604800 armed); `test_zero_and_negative_lifetime_are_invalid`.
- `test_issued_after_now_is_invalid`: `issued_at = now + 1`: `invalid_arm_record`; `now`: `armed`.
- `test_bad_time_format_is_invalid`.

`ExpiryOrderTest`

- `test_expired_allows_cancel`: `require_armed("cancelOrder", ..., allow_expired=True)` passes.
- `test_expired_refuses_risk_adding_place`: a policy decision `ALLOW_LONG_OPTION` is refused `disarmed (arm_record_expired)`.
- `test_expired_allows_close_place`: decisions `ALLOW_POSITION_CLOSE` and `ALLOW_SPREAD_CLOSE` pass.
- `test_expired_with_kill_switch_refuses_everything`.
- `test_protection_runs_past_expiry`: a fake daemon places a close and a cancel before and after the clock passes `expires_at`; both pass; no kill switch written.

`ImageVersionTest`

- `test_other_image_version`: `image_version_changed`.
- `test_observe_voids_record_of_other_version_and_rollback_stays_disarmed`.

`VoidMarkTest`

- `test_issued_at_equal_to_mark_is_void`, `test_one_second_after_mark_is_armed`.
- `test_each_mark_voids`: each of the three marks alone voids the record.
- `test_missing_mark_files_are_no_marks`: directories present, no mark files: `armed`.
- `test_missing_mark_directory_is_unreadable`: a mark directory absent: `void_mark_unreadable`.
- `test_unreadable_mark_disarms`: garbage, a directory at the mark path, 65 bytes, a mark at `now + 3`: `void_mark_unreadable` for each mark.
- `test_mark_written_is_read_back`: `YYYY-MM-DDTHH:MM:SSZ\n`; never lowers; no temp file left.
- `test_restored_old_record_stays_void`.
- `test_signer_arm_voids_previous_record_without_disarm` (signer `cmd_arm` with fake docker, fixed clock across both arms: the second arm waits one second; restoring the first record gives `arm_record_voided`).
- `test_signer_repair_keeps_node_lock_usable`: signer `disarm` repairs a node mark in a fresh directory; the gate can then raise the node mark (lock owner = `mark_owner`).

`DerivedPathTest`

- `test_paths_derived_from_arm_directory`: `ArmGate(root/"arm/ARMED", v)` without other paths arms with a fixture record.
- `test_old_record_path_is_disarmed`: `ArmGate(root/"data/nautilus/ARMED", v)` with a v1 record there: not armed (`arm_signature_unchecked` or `void_mark_unreadable`).
- `test_ignored_void_mark_fails`: with derived paths, a node mark after `issued_at` voids the record (a gate that ignores marks fails this test).

`KillSwitchTest`

- `test_kill_switch_detail`; `test_status_writes_no_persistent_state` (file tree before and after equal); `test_observe_writes_node_mark_and_removal_does_not_rearm`; `test_require_armed_writes_mark_under_kill_switch`; `test_observe_writes_once_per_record`; `test_kill_switch_stat_error_counts_as_active`; `test_node_mark_unreadable_is_repaired_by_observe`.
- `test_kill_switch_during_verify_fault_voids`: sleeping `openssl` fake, kill switch set: `observe()` writes the node mark; after the fault ends and the kill switch is removed: `arm_record_voided`.
- `test_kill_switch_on_expired_record_voids`.
- `test_watchdog_mark_corrupted_while_protection_runs`: garbage watchdog mark: close and cancel refused, `void_mark_unreadable`.

`VerifierTest`

- `test_openssl_missing_is_disarmed`; `test_openssl_timeout_is_disarmed` (sleeping fake, `verify_timeout=1.0`, returns in under 1.5 s); `test_openssl_exit_zero_without_text_is_disarmed`; `test_openssl_other_exit_is_disarmed`.
- `test_fault_is_kept_for_back_off`: two `status()` calls within 10 s with the timeout fake: one process; at 10 s: a second process; after `retry_verify_now()`: a process at once.
- `test_cache_hit_starts_no_process`; `test_cache_key_includes_record_bytes`; `test_cache_key_includes_public_key`; `test_failed_signature_is_cached_as_failure`.
- `test_cached_result_still_checks_time_marks_and_kill_switch`.
- `test_observe_runs_one_evaluation`: counting fake on `_evaluate`: one call per `observe()`.
- `test_health_with_sleeping_openssl_answers_in_time`: `arm_health_block()` with a sleeping fake returns in under 1.5 s.

`OldPathTest`: `test_record_at_old_path_is_ignored`, `test_v1_record_at_new_path_is_invalid`.

`CliTest`: `test_arm_cli_has_no_arm_command`; `test_arm_cli_status_is_pure_and_reports_expiry`; `test_arm_cli_disarm_writes_node_mark`; `test_arm_cli_disarm_write_failure` (`raise_void_mark` patched to raise `OSError`: exit 2 `write_failed`); `test_arm_read_output`.

`exec-node/test_arm_killswitch.py` (watchdog only):

- `WatchdogKillSwitchTest`: `test_watchdog_advances_void_mark_while_kill_switch_exists`, `test_watchdog_writes_nothing_without_kill_switch`, `test_watchdog_mark_never_moves_back`, `test_watchdog_mark_time_is_taken_before_kill_switch_check`, `test_watchdog_overwrites_unreadable_own_mark`, `test_watchdog_logs_once_per_kill_switch_episode`, `test_watchdog_never_touches_an_arm_record`, `test_void_mark_path_comes_from_env`, `test_created_kill_switch_is_followed_by_mark_in_same_cycle`.
- `WatchdogGatewayRequirementTest`: unchanged. `ArmRaceTest`: deleted (the signer has no post-write kill-switch step; 3.10).

`exec-node/test_exec_node.py` (new tests):

- `ArmStateTests`: `test_state_paths_include_arm_dirs`, `test_arm_record_paths`, `test_signer_audit_digest`, `test_consumers_include_signer`.
- `PlanTests.test_switch_moves_arm_state_when_present`.
- `VerifyLogicTests.test_no_arm_record_checks_both_paths`, `VerifyLogicTests.test_signer_audit_digest_compared`.
- `OwnedRuntimeTests.test_compose_mounts_arm_dirs`.
- `RunLiveArmTests`: `test_main_calls_observe_with_retries` (AST: `main()` calls `observe`, no `invalidate_stale_record`); `test_synthetic_stop_kill_switch_writes_node_mark` (fake gate; node mark and `arm_voided` audit line); `test_daemons_start_when_close_only`; `test_health_degraded_when_protection_enabled_and_disarmed`.
- `RigScriptTests`: run `nautilus-arm.sh` with a stub `ssh` and stub `omp-approve` that print their argv: quoting of a reason with spaces and quotes; disarm falls back to `arm_cli disarm` when the signer call fails.

`status/test_collect.py`: `test_collector_reads_no_arm_files` (`collect.py` contains none of `/arm/`, `arm-state`, `/etc/vertex-arm`, `signing-key`).

### 8.2 `recovery/test_vertex_arm_signer.py`

All tests use a temp `Paths` (`key_owner_uid=os.getuid()`, `mark_owner=(os.getuid(), os.getgid())`), fake docker, injected clock and `euid=lambda: 0`.

- `ArgsTest`: `test_invalid_actor`, `test_invalid_reason` (9 and 281 characters, newline, edge space, leading `-`), `test_invalid_image_version`, `test_not_root`.
- `InitKeyTest`: `test_creates_key_pair_and_host_mark`, `test_refuses_existing_key`, `test_rotate_replaces_key_and_voids_record`, `test_rotate_without_key_is_refused`, `test_key_dir_with_wrong_owner_fails` (`key_owner_uid` set to another uid: exit 3 `write_failed`).
- `ArmTest`:
  - `test_arm_writes_signed_record`: exit 0; `ARMED` 0644; signature verifies; payload fields; lifetime 604800; audit `armed`; host mark `issued_at - 1`; output = fake node status plus `audit_id`; no temp file left.
  - `test_issued_at_is_now_after_marks`: marks at t-1: `issued_at == t`.
  - `test_waits_for_mark_at_now`: a mark at t: the clock advances during the wait; `issued_at == t + 1`.
  - `test_mark_ahead_is_refused`: a mark at t+2 that the clock does not reach within 2 s: exit 2 `void_mark_ahead`, nothing written.
  - `test_unreadable_mark_is_refused` (each mark; detail names it).
  - `test_kill_switch_refuses`; `test_version_mismatch`; `test_node_not_running`; `test_two_node_containers`; `test_docker_exception_is_node_unreadable`.
  - `test_lock_busy` (exit 2 `busy` within 6 s); `test_key_missing` (no key; mode 0644).
  - `test_public_key_from_other_pair` (exit 3 `key_mismatch`); `test_openssl_missing` (exit 3 `sign_failed`).
  - `test_deadline_before_write` (exit 3 `deadline`, no `ARMED`); `test_record_write_failure_keeps_old_record` (`write_atomic` raises: exit 3, previous `ARMED` unchanged); `test_mark_failure_after_write` (`raise_void_mark` raises at step 15: exit 3 `write_failed` detail `host void mark`, new `ARMED` present, audit `arm_failed`).
  - `test_readback_failure_after_write` (exit 4); `test_renew_while_armed_same_second` (fixed clock: second arm gets `issued_at + 1`, first record void).
- `DisarmTest`:
  - `test_disarm_without_key_or_node`: exit 0; `ARMED` and the old-path file deleted; host mark = t; output has `readback: false` and parses with `vertex_ibkr_recovery.parse_cli_status`.
  - `test_disarm_never_lowers_host_mark`.
  - `test_disarm_repairs_unreadable_and_future_marks`: garbage node mark and a watchdog mark at t+3600 rewritten to t, owner `mark_owner`; audit `void_mark_repaired` twice.
  - `test_disarm_ignores_signer_lock`: lock held by the test: disarm completes, host mark raised.
  - `test_disarm_with_lock_held_raises_host_mark_within_bridge_timeout`: lock held, slow fake docker: host mark raised in under 1 s; command ends in under 10 s; readback skipped.
  - `test_disarm_write_failure` (`raise_void_mark` raises: exit 3 `write_failed`).
  - `test_concurrent_arm_is_void`: an `arm` that read the marks, then a `disarm`, then the `arm` writes: status `arm_record_voided`.
- `SafetyTest`:
  - `test_subprocess_argv_forms`: AST scan. `subprocess.run` appears only in `sign`, `verify`, `openssl_genpkey`, `openssl_pubout` and `run_docker`; all have `shell=False`; in the first four `argv[0]` is the parameter `openssl`; in `run_docker` `argv[0]` is `DOCKER`, and its first statement is the fixed-form guard followed by `raise`. Docker verbs only `ps` and `exec` with the `nautilus.arm_cli status --json` tail. No `os.system`, `Popen`, network module imports.
  - `test_source_runs_on_python_310`: no `datetime.UTC`, `from datetime import UTC`, `tomllib`, `except*`, `ExceptionGroup`; `ast.parse(source, feature_version=(3, 10))` for the signer and `arm_record_common.py`.
  - `test_output_never_contains_key_or_record_bytes`: after `init-key` and `arm`, stdout and the signer audit contain neither the private PEM body nor the payload base64.

### 8.3 `recovery/test_vertex_ibkr_recovery.py` (changes)

- `scan()`: expected subprocess calls add `("run", "signer_run")`; a guard check for `signer_run` like the one for `nautilus_cli_run`; `ALLOWED_NODE_STRINGS` adds only strings that contain a forbidden text (only `kill_switch_active` today).
- `SafetyScanTest.test_scan_rejects_signer_without_guard`; `SafetyScanTest.test_fixed_identity` (`VERSION == "1.3.0"`, `SIGNER_PREFIX`).
- `NodeExecFormTest.test_only_status_exec_form`; `NodeExecFormTest.test_signer_forms` (accepts the 13-item and 11-item forms; refuses extra argument, missing `--json`, actor starting with `-`, reason with newline, version with space, other program path, `-I` missing).
- `NodeParseTest.test_new_details_and_expiry` (each new detail; `expiresAt`, `closeOnly`, `armedAt` from `issued_at`; a v1 record with `armed_at` still yields `armedAt`).
- `NodeArmTest`: `test_arm_runs_signer` (exact argv, timeout 12, 200); `test_arm_maps_not_running_from_signer` (signer exit 2 `not_running`: 409); `test_disarm_runs_signer_when_node_not_running`; `test_signer_refusals` (each code in `SIGNER_REFUSALS`: 409; unknown code: 502 `cli_failed`); `test_signer_unconfirmed` (exit 4: 502 `arm_unconfirmed`); `test_signer_exit_3` (502 `cli_failed` naming the code); `test_signer_timeout_and_error`.
- `NodeHttpTest`: HTTP round trip for arm and disarm with the fake signer.

### 8.4 TypeScript tests

- `packages/api/src/nautilus-arm.test.ts`: "accepts the new arm details"; "accepts expiresAt, closeOnly and their absence"; "maps the new signer refusals" (`key_missing`, `void_mark_unreadable`, `void_mark_ahead`, `invalid_image_version` -> CONFLICT with the texts); "maps arm_unconfirmed to an upstream error".
- `packages/api/src/golive-send-gate.test.ts`: "names the disarm detail" (badge `running-disarmed`, detail `arm_record_expired`: text contains `(arm_record_expired)`); "refuses an expired arm through the badge".
- `apps/web/src/components/portal/nautilus-arm-control.test.tsx`: "shows armed until"; "shows a hint for each new detail"; "the arm dialog says the arm lasts 7 days and what passes after"; "keeps today's text without expiresAt".
- `scripts/exec-restart/inflight.test.ts`, `run.test.ts`: `checkEngineState` accepts `detail` and `expires_at` and notes "ARMED until"; accepts legacy output; "blocked when arm-read prints the exit-3 error and the legacy read fails"; the probe string contains `nautilus.arm_gate arm-read --json` and the legacy fallback; the registry read-only regex passes.
- `exec-node/compose-invariants.test.ts`: "mounts exactly the expected directories"; "mounts the arm directory read-only into the node only".
- `tests/e2e/nautilus-arm.spec.ts`: "armed until" after arming with the fake bridge; detail `arm_record_voided` after disarm.

## 9 Host step (separate, owner-approved, not in the PR)

Checklist only. Runs inside a deploy window, as root on the trading host unless marked "rig". Each line is checked before the next. Operator notes go to the progress log (section 0), never to the signer audit or the node audit.

Preconditions

- [ ] PR 3 merged; exact-commit CI green.
- [ ] Follow-up cards "market-watch-bot arm paths" and "rig deployer payloads" (section 10) merged.
- [ ] PR 1 live: no container mounts the runtime root as a whole (`portfolio-ui` removed); `docker ps` shows only `redis`, `postgres`, `uptime-kuma`, `netdata`, `ib-gateway`, `nautilus-trader`, `watchdog`.
- [ ] Node DISARMED (`docker exec ibkr-nautilus-exec-node-nautilus-trader-1 python -m nautilus.arm_cli status --json`), no `R/data/KILL_SWITCH` unless the owner set it, no `R/data/nautilus/ARMED`.
- [ ] In-flight check passes (`bun run vertex:exec:safe-restart -- --engine nautilus --check`, rig; it runs the in-flight checks once and never restarts).
- [ ] Host tools: `/usr/bin/openssl version` >= 3.0; `python3 -V` >= 3.10; `timedatectl show -p NTPSynchronized` prints `yes`; `ssh quantvps id -u` prints 0 (rig).
- [ ] Node image: `docker run --rm --entrypoint openssl ibkr-nautilus-exec-node-nautilus:phase01 version` answers, and `docker run --rm --entrypoint id ibkr-nautilus-exec-node-nautilus:phase01 -u` prints 10001, and `docker run --rm --entrypoint sh ibkr-nautilus-exec-node-nautilus:phase01 -c 'test -w /tmp'` exits 0. If any fails: stop; the fix is a node Dockerfile change, outside the owned overlay and outside this PR.

Web first

- [ ] Deploy the web app at the merged commit (`bun run deploy:web:validate`, then `bun run deploy:web`, then `bun run deploy:web:check`, rig). It accepts the old bridge and the new one.

Bridge and signer

- [ ] Run `install-recovery.sh` through the rig deployer with the new payloads. Installer output: tests OK (bridge and signer, host OpenSSL, as root), health 200/401/401, protected containers unchanged.
- [ ] `stat -c '%U %a %n' /opt/vertex-ibkr-recovery/vertex_arm_signer.py /opt/vertex-ibkr-recovery/arm_record_common.py` shows `root 644` for both.

Key

- [ ] `/usr/bin/python3 -I -W ignore /opt/vertex-ibkr-recovery/vertex_arm_signer.py init-key --json`; write the `key_id` (not the key) in the progress log.
- [ ] `stat` shows `/etc/vertex-arm` root 700, `signing-key.pem` root 600, `R/arm` root 755, `arm-signing-public.pem` root 644, `VOID_BEFORE` present.

Directories

- [ ] `install -d -o root -g root -m 0755 R/arm-state`; `install -d -o 10001 -g 10001 -m 0700 R/arm-state/node R/arm-state/watchdog`; `install -o 10001 -g 10001 -m 0600 /dev/null R/arm-state/node/VOID_BEFORE.lock`; same for `R/arm-state/watchdog/VOID_BEFORE.lock`.

Runtime files, images, restart

- [ ] Back up `R/docker-compose.yml`, `R/.env`, `R/nautilus/{arm_gate.py,arm_cli.py,run_live.py}`, `R/watchdog/watchdog.py`; tag the current images `ibkr-nautilus-exec-node-nautilus:pre-pr3` and `ibkr-nautilus-exec-node-watchdog:pre-pr3`.
- [ ] Copy, then compare `sha256sum`: `exec-node/runtime/docker-compose.yml` -> `R/docker-compose.yml`; `exec-node/runtime/nautilus/{arm_gate.py,arm_cli.py,run_live.py,arm_record_common.py}` -> `R/nautilus/`; `exec-node/runtime/watchdog/{watchdog.py,arm_record_common.py}` -> `R/watchdog/`. `R/.env` is not changed. `nautilus-arm.sh` runs on the rig and is not copied.
- [ ] `NAUTILUS_IMAGE_VERSION=pr3-<merge sha12> docker compose -p ibkr-nautilus-exec-node build nautilus-trader watchdog` (the tag stays `phase01`; rollback is a retag).
- [ ] `docker compose -p ibkr-nautilus-exec-node up -d --no-build --no-deps watchdog`.
- [ ] Rig: `bun run vertex:exec:safe-restart -- --engine nautilus` (the probe uses the legacy read against the old node, then recreates the node from the new image).

Checks

- [ ] `arm_cli status --json`: `armed:false`, `detail:no_arm_record`, new `image_version`.
- [ ] `docker exec ...nautilus-trader-1 openssl version` answers; `docker inspect` shows `/app/arm` read-only, `/app/arm-state/node` read-write, `/app/arm-state/watchdog` read-only in the node and read-write in the watchdog; the watchdog has no `/app/arm`.
- [ ] `exec_node.py verify` without a before-snapshot exits 0 (run it here, before the disarm checks below write audit lines).
- [ ] `docker exec ...nautilus-trader-1 python -m nautilus.arm_cli disarm --by host-step --reason "host step check" --json` exits 0 and writes `R/arm-state/node/VOID_BEFORE` (owner 10001).
- [ ] Signer `disarm --by host-step --reason "host step check" --json` exits 0; `R/arm/VOID_BEFORE` raised.
- [ ] Portal Mission control: badge "Running · Disarmed", Arm button present, dialog says 7 days. Do not arm: arming is a separate owner action.
- [ ] One status line per finding in the progress log.

Rollback

- [ ] Retag the `pre-pr3` images to `phase01`, restore the backed-up files, recreate the watchdog, recreate the node with the safe restart. Reinstall the previous bridge from its `rollback-<ts>` directory. The key and `R/arm` may stay; the old node does not read them and stays DISARMED.

## 10 Follow-up cards

| Card | Content | When |
| --- | --- | --- |
| market-watch-bot arm paths | `market_watch/vertex_v3.py`: map `NAUTILUS_ARMED_PATH` to `R/arm/ARMED` and pass the key, the three mark paths and `KILL_SWITCH_PATH` through `node_env()`; load `R/nautilus/arm_record_common.py` next to `arm_gate.py`; use host `/usr/bin/openssl`; test that a voided record is refused | before the host step |
| rig deployer payloads | substitute `__SIGNER_PY__`, `__SIGNER_COMMON_PY__`, `__SIGNER_TEST_PY__` (7.3) | before the host step |
| Remove `LEGACY_ARM_READ` | delete the legacy fallback in `scripts/exec-restart/engines.ts` and its test | after the host step |
| Pre-expiry alert | `nautilus_health_alert.py` sends one message 24 hours before `expires_at` and one at expiry | after the host step |
| Host kill-switch observer (candidate) | systemd path unit on `R/data/KILL_SWITCH` that runs a signer `void` command (review IC-4) | owner decides |
