# Free EDGAR & Fed Research Catalysts (Keyless OpenBB Pipeline)

![Before and after: 3 keyless OpenBB collectors wired into 4 Postgres tables, 4 oRPC endpoints, and 4 MCP tools](before-after.svg)

Card `vertex-quants-md-free-edgar-fed-catalysts`, 2026-12-23. Implements the four free primary-source
research capabilities identified in the quants.md 94-skill audit:

1. **#68 FOMC Statement Diff & SEP Dot-Plot Shift** (`fed-fomc-text` -> `openbb.fomcDiff` / `openbb_fomc_diff`)
2. **#63 SEC 10-K / 10-Q Forensic Red-Flag Diff** (`sec-forensic-filings` -> `openbb.secForensicDiff` / `openbb_sec_forensic_diff`)
3. **#71 IPO Lockup & Secondary Offering Catalyst Calendar** (`sec-equity-catalysts` -> `openbb.ipoLockupCalendar` / `openbb_ipo_lockup_calendar`)
4. **#70 Short-Squeeze & Dilution Overhang Scorer** (multi-table synthesizer -> `openbb.shortSqueezeDilution` / `openbb_short_squeeze_dilution`)

## Scope and safety

- **Research context only.** Every table, oRPC route, and MCP tool is strictly read-only research context.
  No order, execution, arming, risk, or share-trading path is touched.
- **No shares ever.** Scorer and calendar outputs explicitly note that Vertex does not open share positions
  or place orders from catalyst scores.
- **Zero paid APIs and zero new secrets.** All sources are free primary public endpoints:
  `federalreserve.gov`, SEC EDGAR (`data.sec.gov`, `www.sec.gov`, `efts.sec.gov` through `sec_guard` with
  the existing `VERTEX_RESEARCH_CONTACT_EMAIL` fair-access header and <= 8 req/s rate limit), and existing
  FINRA tables (`openbb_short_interest`, `openbb_short_volume_daily`).

## Feeds, tables, and contracts

|Capability|Collector job|Free upstream|Postgres table(s)|oRPC / MCP surface|
|---|---|---|---|---|
|FOMC statement diff & dot-plot shift|`fed-fomc-text` (Stage 1)|`federalreserve.gov` FOMC calendars, statement HTML, SEP `fomcprojtabl*.htm`|`openbb_fomc_statements`, `openbb_fomc_dot_plot`|`openbb.fomcDiff` / `openbb_fomc_diff`|
|SEC 10-K/10-Q forensic red-flag diff|`sec-forensic-filings` (SEC Stage 8)|SEC EDGAR company tickers, submissions, primary 10-K/10-Q HTML (`sec_guard`)|`openbb_sec_forensic_sections` (+ `openbb_company_fundamentals`)|`openbb.secForensicDiff` / `openbb_sec_forensic_diff`|
|IPO lockup & secondary/ATM calendar|`sec-equity-catalysts` (SEC Stage 9)|SEC EDGAR submissions + EFTS S-1/424B4/S-3/424B5/F-1/F-3 (`sec_guard`)|`openbb_sec_equity_catalysts`|`openbb.ipoLockupCalendar` / `openbb_ipo_lockup_calendar`|
|Short-squeeze & dilution scorer|Synthesizes stored feeds|FINRA SI, Reg SHO short vol, SEC FTD, SEC XBRL fundamentals, SEC equity catalysts|5 existing + new OpenBB tables|`openbb.shortSqueezeDilution` / `openbb_short_squeeze_dilution`|

## Migration and rollback

- Migration `0125_openbb_edgar_fed_catalysts.sql` creates `openbb_fomc_statements`, `openbb_fomc_dot_plot`,
  `openbb_sec_forensic_sections`, and `openbb_sec_equity_catalysts` with primary keys, indexes, strict CHECK
  constraints, and role-guarded `GRANT SELECT, INSERT, UPDATE, DELETE ... TO "vertex_research"`.
- Rollback `packages/db/rollback/0125_openbb_edgar_fed_catalysts.down.sql` refuses to drop tables while any
  row exists.
