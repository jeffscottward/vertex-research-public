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

- Migration `0127_openbb_edgar_fed_catalysts.sql` creates `openbb_fomc_statements`, `openbb_fomc_dot_plot`,
  `openbb_sec_forensic_sections`, and `openbb_sec_equity_catalysts` with primary keys, indexes, strict CHECK
  constraints, and role-guarded `GRANT SELECT, INSERT, UPDATE, DELETE ... TO "vertex_research"`.
- Rollback `packages/db/rollback/0127_openbb_edgar_fed_catalysts.down.sql` refuses to drop tables while any
  row exists.

## Fresh-context review

Round 1 (on `dbd244c7`) found 3 major (P1), 7 minor (P2), and 4 nit (P3) findings. All 14 were
fixed and regression-tested:

1. Tracked HTML `rowspan` + `colspan` in `fomc_text.py`'s `_TableParser` 2D grid so Fed SEP
   `<th rowspan="2">Variable</th>` headers align every projection year accurately (`2026`, `2027`,
   `2028`, `longer_run`).
2. Anchored SEC forensic section heading regexes to line starts (`re.MULTILINE`) and preferred
   terminated spans over unterminated fallbacks so in-body cross-references never hijack Item 1A.
3. Ordered unbounded `secEquityCatalysts` queries newest/upcoming-first (`desc(coalesce(event_date, filed_on))`)
   and bounded `shortSqueezeDilution`'s catalyst lookup to `fromDate: nyDate(-365)` (`limit: 200`).
4. Ignored HTML5 void tags when tracking `_article_depth` in `_StatementParser`.
5. Respected `meetingDate` and `compareMeetingDate` for `dotPlotShift` in `computeFomcDiff`.
6. Required both squeeze and dilution scores to be measured before classifying `"squeeze_with_low_dilution"`
   or `"quiet"` (falling back to `"insufficient_data"` when a required counterpart dimension is null).
7. Capped PG `integer` (`int4`) columns at `2_147_483_647` in both Zod and `rows.py`, enforced
   UTF-16 length + NUL-byte rejection + ASCII printable HTTPS URLs, and simplified `isoDate`.
8. Validated `primaryDocument` path segments against traversal/query/fragment, passed explicit
   `max_bytes` caps to `http_text`, and stripped HTML before scanning text.
9. Treated HTTP 404 on SEC catalyst documents as an upstream failure instead of misclassifying
   empty text into orphaned rows.
10. Returned `severity: "insufficient_data"` in `computeSecForensicDiff` when no forensic sections
    exist and no XBRL risk fired, omitted `delta +N` without a prior section, used `values.cut()`,
    widened lockup regex to 4 digits, preferred the last EFTS ticker token, deduplicated CIKs/accessions
    in tracked-symbol scans, and fixed the `S-1/A` typo in `openbb.md`.

Round 2 (on `b567fdeb`) verified all 14 fixes with 0 P1, 0 P2, and 2 P3 nits, both fixed before
push:

1. Restored `.max(max)` on `utf16Safe` in `packages/api/src/contracts/openbb-catalysts.ts` so
   `packages/api/openapi.json` keeps explicit `maxLength` bounds alongside NUL-byte rejection.
2. Added `"\x00" not in value` checks to `"label"` and `"text"` in `services/openbb/vertex_openbb/rows.py`
   for full NUL-byte parity with Zod and PostgreSQL UTF-8 `text`.

## Live check, 2026-12-25

A run of all three jobs against the real sites showed errors that the hand-written fixtures hid. They
were fixed and checked on about 250 real EDGAR filings:

|Found on real filings|Now|
|---|---|
|The IPO search failed on HTTP 500 and gave 0 lockups; it also read only the 25 most relevant hits|Up to 4 tries per page, at most 3 pages and 200 prospectuses, a warning beyond that: 109 IPO rows in one run|
|The Rule 701 wait ("90 days") was stored as an explicit 90-day lockup|Only windows that run from the offering count; the most frequent one wins|
|Bond sales of AMZN, META, NVDA and NFLX counted as equity dilution|Debt-only filings give no row|
|Authorized shares and market sizes were stored as offering size|Size comes from the price table or headline, else null|
|Follow-ons were labeled IPO; SPAC lockups got an assumed date|Follow-ons are `secondary_offering`; SPAC lockups without a date stay undated|
|`EFFECT` notices counted the same shelf twice|`EFFECT` is not collected|
|Every audited 10-K had a "material weakness" hit from standard auditor wording|0 hits for AAPL and GME, 7 to 19 for 14 filers that report a weakness|
|The auditor section could include all notes to the financial statements|It ends at the auditor's signature line|

Round 3 (two fresh reviewers on `bb138f82`, with the live output) found 4 P1, 16 P2 and 12 P3
findings. All are fixed with tests that use the real wording. The largest ones:

|Found|Now|
|---|---|
|8 of 12 FOMC statements had no target range: "by 1/4 percentage point to ...", U+2011 hyphens|All 12 are read; a statement without a range gives a warning|
|COST and META risk factors were the table-of-contents line, so an unread filing looked clean|All 120 sections of the 10 stocks are read in full; a missing one is reported and never scores `low`|
|A Fed release that is not a policy statement was compared as a meeting|Only "FOMC statement" releases are stored|
|A 10:1 split read as +900% dilution; "YoY" growth covered 9 months|Adjusted for stored splits, 330 to 400 days apart, else unknown|
|A 10-K was compared with a 10-Q|Only the same form|
|A failed search page dropped the pages already read; jobs went on after HTTP 403|Read pages are kept; the first refusal ends the job|
|One POST of the sections was close to the 1 MiB request limit|The tick splits POSTs at 900,000 bytes|

Round 4 (a third fresh reviewer on `15dadb41`) found 1 P1 (a type error), 4 P2 and 4 P3 findings, all
fixed: share counts, fails and short positions use the split basis of their own day, a tie between
lockup windows goes to the one the text names most, and IPOs whose cover is an image are recognized.

Round 5 (a fourth fresh reviewer on `a284ee79`) found no P1, 2 P2 and 3 P3 findings, all fixed: a count
filed after a split is taken back to a settlement day before it, a refusal on a later search page also
ends the job, a staged lockup shows its first release, and a corrected null replaces a stored value.
