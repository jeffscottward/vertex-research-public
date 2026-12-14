# Stage 7: Design Critic Report (`egm-design`)

**Verdict:** FAIL before remediation (6 Blockers, 6 Majors, 3 Nits).

## Blockers

1. **Unsigned OI/Volume + hard-coded dealer sign turns "DeLorenzo Opposing-CHEX" into an algebraic tautology (`design.md:74-92, 118`):** Live PIT probe confirmed QuantData `NET_OPEN_INTEREST` and `NET_VOLUME` return unsigned non-negative counts (`negC=0, negP=0`). Rename filter to Unsigned-Count Wall Concentration Proxy, state contrast with DeLorenzo's Cboe Open-Close signed data, and reconcile dealer-sign assumptions across CHEX, GEX regime splits, and Control C.
2. **Gate G1 statistical significance & multiple-testing bias (`design.md:52, 70, 76-91, 103-112, 144`):** Freeze ONE primary pre-registered specification for GO/NO-GO (label all other cells exploratory); replace Gate G1 `or` clause with `Net EV > $0` AND fixed-seed bootstrap 95% CI lower bound `> 0`.
3. **Unverified PIT integrity of QuantData historical `heat-map` snapshots (`design.md:33-35`):** Live 3-date PIT probe (`2026-06-15`, `2026-10-15`, `2026-12-11` at `10:00`, `15:05`, `15:45 ET`) verified `NET_VOLUME` strictly increases intraday and `NET_OPEN_INTEREST` remains stable intraday. Record this verified PIT gate in `design.md`.
4. **Single-day SPY-only BS pricing calibration & missing wing-IV rule (`design.md:39-44, 70, 122-129`):** Live multi-ticker/multi-date check confirmed `17:00 America/New_York` (`115m` at `15:05 ET`, `MAE_delta = 0.0014–0.0075`) across SPX, XSP, and QQQ in EDT and EST (2025–2026). Define explicit missing-wing-IV rule (never fall back to ATM IV; exclude & report drop rate).
5. **Candidate 2B lookahead, uncalibrated rolled-IV pricing, and unmatched 4-leg controls (`design.md:107-118`):** Exclude Candidate 2B from GO/NO-GO (use 1m OHLC strictly for path-breach / false-stop-out diagnostic) and add matching 2-leg single-side controls for Candidate 2A.
6. **Missing mandatory `feature-spec-standard.md` sections (`design.md:1-154`):** Add **Goals & Non-Goals**, **Alternatives Considered**, and **Risks & Mitigations** (including QuantData shared 240 req/min quota contention and unverified storage rights).

## Majors

1. **Underpowered OOS sample:** Expand to 300 continuous SPX sessions (150 IS / 150 OOS), 150 QQQ (75 IS / 75 OOS), and 100 XSP (50 IS / 50 OOS).
2. **Tick-violating cost model & zero-bid wing exit:** Enforce real SPX tick minimums (`$0.05` `< $3`, `$0.10` `>= $3`), `$1.60/contract` SPX fee, moneyness-widened exit spread on breached legs, and skip closing long wings with `mid <= $0.05`.
3. **Gate G2–G5 loopholes:** Trigger NO-GO on any G1–G5 failure; remove G3 escape clause; add paired bootstrap EV & McNemar containment tests in G2; quantify G4.
4. **Signal math ambiguities:** Unify `EM_1505 := EM_55m`; replace raw dollar CHEX threshold with dimensionless concentration ratio (wall share of total 0DTE CHEX) to avoid spot/volume drift.
5. **SPX 20-pt wing / Iron Fly `<= 2% NLV` sizing conflict:** Defer Iron Fly; report any single-lot cap exclusions symmetrically across paired controls.
6. **Calendar (`2026-07-02` is full session; DST guard) & `16:00 ET` SPX settlement proxy:** Reuse `strategies.imom.data` calendar + dynamic full-session bar check; mark `S_1600` as approximate settlement proxy with `±2 pt` pin sensitivity.

## Nits

1. Pre-list known live-telemetry defects (`0.5`-day floor, `gammaModel` skipping 0DTE, 5-min `CHAIN_TTL_MS`).
2. Enforce explicit `CHEX_wing < 0` below spot and `> 0` above spot (near-spot $d_2$ sign guard).
3. Specify fixed `$100,000` non-compounded NLV denominator for Gate G5 max drawdown.
