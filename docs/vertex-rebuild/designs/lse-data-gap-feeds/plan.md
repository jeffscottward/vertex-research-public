# LSE Data-Gap Feeds (Keyless OpenBB Pipeline)

![Before and after: 5 LSE data-gap feeds wired through keyless public upstreams into Postgres, oRPC and MCP](before-after.svg)

Card `vertex-lse-data-gap-feeds`, 2026-11-28. Closes the five data-feed gaps recorded by
`vertex-londonstrategicedge-tools` (see PR #505 and `docs/vertex-rebuild/openbb.md`) using
authoritative, keyless, free public upstreams inside the existing `services/openbb` -> Postgres ->
oRPC -> MCP pipeline.

## Scope and safety

- **Research only.** Read-only market, fundamental, sovereign, macro and maritime research feeds.
  No order, arming, execution, or risk path is touched.
- **Zero paid providers and zero new secrets.** Every feed uses a public keyless upstream (or the
  existing SEC fair-access `User-Agent` contact header via `sec_guard`).
- **Explicit AIS regional scope.** Fintraffic Digitraffic Marine AIS provides live CC BY 4.0 vessel
  telemetry for Baltic/Nordic waters (`coverageRegion: "baltic_nordic"`). Worldwide satellite or
  chokepoint AIS (Suez, Hormuz, Malacca, Panama) still requires a keyed or commercial provider and
  is never mislabelled as global.

## Feeds and contracts

|Feed|Job|Upstream|Storage|Read surface|
|---|---|---|---|---|
|Fundamentals|`sec-fundamentals`|SEC EDGAR XBRL CompanyFacts (`sec_guard`, stage 7)|`openbb_company_fundamentals`|`openbb.fundamentals` / `openbb_fundamentals`|
|Dividends & splits|`yahoo-dividends`|Yahoo Finance v8 chart `events=div,splits`|`openbb_corporate_actions`|`openbb.dividends` / `openbb_dividends`|
|Sovereign yields|`sovereign-yields`|ECB SDMX daily EUR AAA curve + FRED keyless 16x 10Y|`openbb_macro_points`|`openbb.macro` / `openbb_macro`|
|Global macro heatmap|`global-macro`|World Bank v2 (15 economies x 4) + FRED keyless 8x 3M|`openbb_macro_points`|`openbb.macro` / `openbb_macro`|
|AIS ship tracking|`ais-vessels`|Fintraffic Digitraffic Marine AIS (CC BY 4.0)|`openbb_ais_vessels`|`openbb.aisVessels` / `openbb_ais_vessels`|

## Migration and rollback

- Migration `0105_openbb_lse_data_gap_feeds.sql` creates `openbb_company_fundamentals`,
  `openbb_corporate_actions`, and `openbb_ais_vessels` with primary keys, indexes, strict CHECK
  constraints, and role-guarded `GRANT SELECT, INSERT, UPDATE, DELETE ... TO "vertex_research"`.
- Rollback `packages/db/rollback/0105_openbb_lse_data_gap_feeds.down.sql` refuses to drop tables
  while any row exists.

## Review

Fresh-context diff review (round 1) found 2 major (P1), 5 minor (P2), and 6 nit (P3) findings.
All 13 were fixed before commit:

1. Replaced `z.coerce.boolean()` on `openbb.aisVessels` `movingOnly` with an explicit boolean /
   `"true" | "false" | "1" | "0"` query-string union so `?movingOnly=false` and `?movingOnly=0`
   parse to `false`.
2. Fixed `sec-fundamentals` to pick the earliest original filing for `(periodEnd, formType, metric)`
   so later comparative 10-K/10-Q filings never overwrite an earlier period's `fiscalYear` or
   `fiscalPeriod`, dropped cover-page `dei` shares dates, rejected `bool`/over-10-digit CIKs, and
   paired derived `free_cash_flow` accession numbers with the latest filing date.
3. Bounded `ais_vessels.imo` to Postgres `int4` max (`2_147_483_647`) across `ais.py`, `rows.py`,
   and the Zod contract.
4. Changed HTTP 404 handling in `sovereign.py`, `dividends.py`, and `fundamentals.py` from
   `ctx.ok()` to `ctx.failed(..., UpstreamError("not_found", ...))` so broken URLs fail the job.
5. Stripped `\x00` NUL bytes from untrusted AIS text fields, caught malformed `/vessels` JSON
   gracefully, and deduplicated AIS rows by `mmsi` before applying the 500-row cap.
6. Used `ctx.core_and_stocks` in `dividends.py`, removed unused imports, updated `openbb.md` job
   counts (`27`), SEC stages (`3-7`), and schedule table, updated `vertex-openbb.steps` comments,
   scoped FRED fixture trimming to the new sovereign/short-rate series, and preserved literal UTF-8
   in row-validation fixtures.
