# Goldfish Annotated Review Report — `gauntlet-council-audit.md`

![Vertex Research Gauntlet Council Audit: Before vs After Architecture and 7-Role Health Scorecard](../../gauntlet-council-audit-before-after.svg)

**Target:** `docs/vertex-rebuild/gauntlet-council-audit.md` and dark SVG architecture diagrams (`gauntlet-council-audit-before-after.svg`, `gauntlet-council-dependency-graph.svg`, `gauntlet-council-data-control-flow.svg`) — first draft against baseline `580be68a`.

**Review Mode:** Consolidated report with all review rubrics (Codebase Verification & Factual Accuracy, Design Critic & Completeness, Visual Art / SVG Geometry & Public-Repo Hygiene) — selected automatically per standing owner decision (2026-11-15, made permanent 2026-11-18, owner Discord message (private)).

**Resolution Gate:** Auto accept (standing owner decision, 2026-11-13, owner Discord message (private)): every `PROPOSE FIX` was applied directly to `docs/vertex-rebuild/gauntlet-council-audit.md` and all three dark SVG diagrams (plus re-exported PNG). No finding required an owner-only fact, so there are zero `ESCALATE` items.

**Publication note:** This review was done on the full audit document. Before publication in this public repository, the detail of the open findings `S1`-`S3`, `S5`-`S7` and `D1` was moved to the private audit record. The edits below that concern those findings were applied to the full document; the public document shows only the finding ID, severity, domain and remediation ID for them.

**Counts:** 1 consolidated multi-rubric fresh-context Goldfish review (`egm-goldfish-consolidated-reviewer`), **9 issues found**: **9 `PROPOSE FIX` (all 9 applied)**, **0 `CONTEST`**, **0 `DECLINE`**, **0 `ESCALATE`** (`0 Blocker` · `4 High` · `3 Medium` · `2 Low`).

---

## Prioritized Findings and Resolutions

### [Issue 1] SVG Text Overflows, Header/Badge Collisions, Canvas Clipping & Arrow-Over-Text Intersections Across All 3 SVGs — High

- **Raised by:** Visual Art, SVG Geometry & Public-Repo Hygiene Rubric
- ***AI Suggestion:*** `PROPOSE FIX` (applied).
- ***Justification:*** TrueType `hmtx` glyph-width measurement against Linux `DejaVuSans.ttf` / `DejaVuSans-Bold.ttf` (resolved by `fc-match` and rendered by `rsvg-convert`) identified header/legend overlap, canvas clipping (`+18.3px`), conformance-badge overflow, an arrow slicing through Layer 3's header in `gauntlet-council-dependency-graph.svg`; scorecard heading/subtitle overlap, AFTER panel title overflow, tier subtitle overflows, and dashed-line/label overlap in `gauntlet-council-audit-before-after.svg`; and Node 3 title/badge collision plus 8 card line overflows in `gauntlet-council-data-control-flow.svg`.
- ***Applied Edit:*** Re-laid out typography sizes, padding, legend placement, callout routing, and copy lengths across all 3 SVGs and re-exported `docs/vertex-rebuild/gauntlet-council-audit-before-after.png` via `rsvg-convert`. Re-verified mathematically with a Python `DejaVuSans` `hmtx` bounding-box & collision script: **0 canvas overflows, 0 box overflows, 0 text-to-text collisions, and 0 text-to-badge collisions** across all 3 SVGs.

### [Issue 2] Missing & Inconsistent Owner Decision Gate Tags vs. Section 6 Policy and `scripts/ci/merge-conditions.ts` — High

- **Raised by:** Design Critic & Completeness Rubric + Codebase Verification Rubric
- ***AI Suggestion:*** `PROPOSE FIX` (applied).
- ***Justification:*** `D1`, `D2`, and `D3` lacked `— Owner Gate` tags in Section 5.5 despite `P0-1`, `P0-2`, and `P1-3` being marked `YES` in Section 6; `P2-5` (unifying `infra/quant-vps` + live atomic cutover) and `P2-3` (security hardening findings `S5` and `S6`) were marked `NO`; `P0-5` bundled a live QuantVPS systemd unit with OTel code; `P0-6`/`P3-2` touch `services/execution-kernel/` (an `OWNER_DECISION_PATH_PREFIXES` path); and `P3-1` bundled a security-gated `S7` item with autonomous docs.
- ***Applied Edit:*** Added `— Owner Gate` to `D1`, `D2`, `D3`, `S5`, and `S6`; changed `P2-3` and `P2-5` to **`YES`**; moved the security-gated `S7` item into `P2-3`; annotated `P0-5` as `YES (QuantVPS unit) / NO (OTel code)`; and annotated `P0-6` and `P3-2` with the `scripts/ci/merge-conditions.ts` owner-decision note for `services/execution-kernel/`.

### [Issue 3] Cross-Artifact Factual Contradictions Between Markdown Tables/Text and the 3 SVGs — High

- **Raised by:** Codebase Verification & Factual Accuracy Rubric
- ***AI Suggestion:*** `PROPOSE FIX` (applied).
- ***Justification:*** Seven cross-artifact discrepancies were detected: composite row said `10 P0 / 24 P1` vs actual `10 P0 / 22 P1` (`43` total); `dependency-graph.svg` listed stale `src` counts (`671`/`14`/`384`/`146` vs verified `670`/`13`/`403`/`149`); systemd unit totals alternated between `64` and `66` (`36 .service + 1 .service.in + 28 .timer + 1 .path = 66`); Layer 4 infra cards summed to `20` instead of `21` (omitting `infra/docker`); outbound fetchers alternated between `14` and `21`; `data-control-flow.svg` cited an orphan `(78/100)` label; and `before-after.svg` labeled the center arrow `P0-P2` while including Wave-3 `P3-1` skills and omitted Cybersecurity's `95+` target.
- ***Applied Edit:*** Reconciled all 7 numbers identically across `gauntlet-council-audit.md` and all 3 SVGs (`10 P0 / 22 P1`, `670 / 13 / 403 / 149`, `66` systemd units, `2 + 19 = 21` `infra/*` modules incl. `infra/docker`, all `21` outbound fetchers, removed orphan `78/100`, updated arrow to `P0-P3` and subtitle to `90+ target (95+ Security)`).

### [Issue 4] Broken Relative Link & Premature Resolution Claim for `goldfish_review_report.md` — High

- **Raised by:** Codebase Verification Rubric + Visual/Link Hygiene Rubric
- ***AI Suggestion:*** `PROPOSE FIX` (applied).
- ***Justification:*** `gauntlet-council-audit.md` linked to `./designs/vertex-gauntlet-council-audit/goldfish_review_report.md` before the report existed on disk.
- ***Applied Edit:*** Authored and committed this report in the same commit and updated Section 7 of `gauntlet-council-audit.md` with exact verified counts (`9/9 PROPOSE FIX findings applied, 0 CONTEST, 0 DECLINE, 0 ESCALATE`).

### [Issue 5] Codebase Metric Imprecisions (`RUNTIME_JSON_READERS`, Raw SQL Count, `ibkr-history` Toolchain Pin, File LOCs, Hybrid Services) — Medium

- **Raised by:** Codebase Verification & Factual Accuracy Rubric
- ***AI Suggestion:*** `PROPOSE FIX` (applied).
- ***Justification:*** Repo verification measured `66` `RUNTIME_JSON_READERS` keys (`304` refs), `12` production (+ `1` `*.test-support.ts`) raw-SQL files in `packages/api/src/server/`, `ibkr-history` (service removed 2026-12-25) lacking its own `rust-toolchain.toml` (the `1.95.0` pin lives inside `vendor/ibapi-3.3.0/rust-toolchain.toml`), exact LOCs of `3,217` (`arm_gate.py`) and `3,142` (`vertex_history.py`), and `contracts` + `kernel-bridge` being hybrid Rust+Python (`8` Py-only + `2` hybrid).
- ***Applied Edit:*** Updated all 5 metrics across `gauntlet-council-audit.md` and `gauntlet-council-dependency-graph.svg`.

### [Issue 6] Underspecified Acceptance Criteria, Burndown Arithmetic (`207 > 200`), and Global PG Timeout Risk in Section 6 — Medium

- **Raised by:** Design Critic & Completeness Rubric + Codebase Verification Rubric
- ***AI Suggestion:*** `PROPOSE FIX` (applied).
- ***Justification:*** A cluster-wide Postgres `statement_timeout=10s` would break `pg_dump`, migrations, and bulk ingest; `P1-8` quick wins have a 5-file overlap (`32 + 25 + 21 - 5 = 73`, leaving `207 > 200`); `P0-2`, `P1-1` and `P1-2` omitted safety bounds that are recorded in the private audit record; `P1-3` omitted RPO/RTO, backup key separation, and restore-drill alerting.
- ***Applied Edit:*** Updated `P0-2`, `P0-3`, `P1-1`, `P1-2`, `P1-3`, and `P1-8` (plus Checklist Section 3.2) with every missing safety bound, exact burndown arithmetic (`73` unique + `>= 7` additional baseline files -> `<= 200`), and role-scoped Postgres timeouts.

### [Issue 7] Single-User SaaS Deployment Checklist Missing Four Essential Production Release Gates — Medium

- **Raised by:** Design Critic & Completeness Rubric
- ***AI Suggestion:*** `PROPOSE FIX` (applied).
- ***Justification:*** Section 3.2 lacked checkboxes for approved origin & TLS parity (`scripts/deployment/destination.ts`), tested 1-command rollback drill (QuantVPS + Cloudflare), host secret handling criteria (private audit record), and pre-cutover `DISARMED` / market-closed verification.
- ***Applied Edit:*** Added all four verification checkboxes to Section 3.2 of `docs/vertex-rebuild/gauntlet-council-audit.md`.

### [Issue 8] Missing `<title>` and `<desc>` SVG Accessibility Elements Across All 3 Diagrams — Low

- **Raised by:** Visual Art, SVG Geometry & Public-Repo Hygiene Rubric
- ***AI Suggestion:*** `PROPOSE FIX` (applied).
- ***Justification:*** All three SVGs declared `role="img"` and `aria-label` but omitted `<title>` and `<desc>` children for assistive tech and standalone viewing.
- ***Applied Edit:*** Added semantic `<title>` and `<desc>` elements as the first children inside `<svg>` in all three diagrams.

### [Issue 9] Minor Path, Unit-Label & LOC-Cap Consistency Polish in Audit Prose — Low

- **Raised by:** Codebase Verification & Factual Accuracy Rubric + Design Critic Rubric
- ***AI Suggestion:*** `PROPOSE FIX` (applied).
- ***Justification:*** `P0-5` proposed a new connectivity subdirectory under a `quantvps` suffix contradicting `P2-5`'s consolidation; Table 2.3 mixed LOC (`1,002`) with file count (`429`); `P2-1`'s `<=1,500`/`<=1,000` caps needed framing as Wave-2 intermediate ceilings toward Pillar 7's `<=600 LOC` target; and `docs:check` requires every backticked repo path to exist on disk.
- ***Applied Edit:*** Aligned `P0-5` under `infra/quant-vps/systemd/`, clarified Table 2.3 (`1,002 1st-party LOC + 429 vendored files`), framed `P2-1` caps as Wave-2 intermediate ceilings, expanded the ellipsized journal path to `services/execution/vertex_execution/journal.py:321`, and phrased future uncreated files in prose so `bun run docs:check` passes cleanly.
