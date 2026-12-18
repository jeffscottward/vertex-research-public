# Data source: Moby stock picks

Updated: 2026-12-17. Status: **active private host integration (research and defined-risk option proposals only)**. Cards `vertex-moby-propicks` (manual foundation) and `vertex-moby-integration` (automated private host sync).

Moby is a paid investment-research site (the owner has a personal subscription). Vertex stores its stock picks and flagship portfolio holdings as dated pick lists (see [pick lists](../pick-lists.md)) and ingests major macro commentary as private research-only Market Notes. The source slug is `moby`. Vendor names stay in data, documentation, and private operator host scripts only. Core code uses the generic pick-list port and contracts.

Design specification: [Moby Research Integration into Vertex](../../specs/research/moby-vertex-integration.md).

## Owner decision and privacy boundary

- **Owner decision** (2026-12-17, owner Discord message (private)): the owner approved integrating Moby into Vertex for research, screening, `TMOBY` bucket maintenance, and macro Market Notes using the owner's personal subscription.
- **Research and proposals only**: no order placement, no arming, no broker writes, no risk-setting edits, and no share positions (owner decision, 2026-12-10, owner Discord message (private)). The `/pick-lists` Buy Proposal panel suggests only defined-risk call debit spreads capped at 2% of account value (owner decision, 2026-11-02, owner Discord message (private)).
- **Terms and personal-use boundary**: read on 2026-11-05 from `https://moby.co/terms` ("Last updated: January 1st, 2026"; Section 1.4 restricts scraping/reverse engineering and limits use "solely for your own personal or internal business purposes"; `robots.txt` sets `Content-Signal: search=yes,ai-train=no,use=reference`). All subscription access runs privately on the owner's host with the owner's personal credentials (mode `0600`). Paid Moby text, private API endpoints, internal payload schemas, credentials, tokens, and HAR files never enter `vertex-research-public` or any public page.

## Import routes

### Automated private host sync (active)

A private host sync runner reads the owner's personal subscription under conservative rate limits (`>= 3 s` between requests, 25-hour local response cache, exponential backoff on HTTP 429 at 30 s / 60 s / 120 s stopping after 3 retries), validates the complete payload locally, stages it inside a `0700` runtime directory, and posts snapshots through the generic Vertex importer:

```sh
bun run vertex:pick-lists -- import --adapter json --file <staged.json> --method adapter --sync-bucket value-picks=TMOBY
```

- Provenance: `source: "moby"`, `sourceLabel: "Moby"`, `method: "adapter"`.
- Three dated lists are maintained:
  - `stock-picks` ("Moby Stock Picks"): latest up to 50 unique tickers ordered newest first, with sector, positive target price, pick date, rating, and concise private paraphrased thesis.
  - `value-picks` ("Moby Value & Quality-Value Picks"): rule-based filter of `stock-picks` matching the 2026-12-17 regime audit (Core Value sectors plus large/mega-cap non-speculative picks). Automatically refreshes the equal-weight **`TMOBY`** bucket via `pickLists.syncBucket` (a no-op when name and members are unchanged, preserving `baseDate`).
  - `flagship-portfolio` ("Moby Flagship Portfolio"): latest Flagship rebalance equity holdings with source percentage weights converted to `0..1` fractions.
- Macro commentary: major macro/regime reports and macro-filtered daily callouts are added to Vertex Market Notes via `vertex-market-note add` using deterministic `--theme`, `--claim`, `--stance`, `--confidence`, and short `--review-by` windows (zero unattended LLM calls, two-layer slug deduplication, research context only).

### Manual import (also supported)

The owner or an operator can also import any list manually from `/pick-lists` (CSV/paste) or via the CLI (`--method manual`):

```sh
bun run vertex:pick-lists -- import --adapter json --file moby-picks.json --dry-run
bun run vertex:pick-lists -- import --adapter json --file moby-picks.json
```

The command posts each list to `pickLists.import` with the operator's agent write key (`VERTEX_AGENT_API_KEY`, never printed) and `redirect: "error"`.

### Document format (dummy data)

```json
{
  "source": "moby",
  "sourceLabel": "Moby",
  "lists": [
    {
      "slug": "stock-picks",
      "name": "Moby Stock Picks",
      "asOf": "2026-12-17",
      "members": [
        {
          "symbol": "AAAA",
          "rank": 1,
          "sector": "Financials",
          "rating": "Buy",
          "targetPrice": 123.45,
          "addedOn": "2026-12-15",
          "thesis": "Dummy thesis text. Replace with a brief private summary."
        },
        { "symbol": "BBBB", "rank": 2, "sector": "Health Care" }
      ]
    }
  ]
}
```

### Field mapping

| Source field | Pick-list field | Rule |
| --- | --- | --- |
| Ticker | `symbol` | Upper case, `^[A-Z][A-Z0-9.-]{0,9}$`. Non-equity rows (such as cash or totals) are dropped. One row per symbol per list. |
| Position in the list | `rank` | `1` = first (newest first for picks; highest weight first for flagship holdings). |
| Weight (flagship holdings) | `weight` | Fraction `0..1` (stored with up to 8 decimals; the `TMOBY` bucket still uses equal weights). |
| Recommendation | `rating` | Free text, at most 40 characters. |
| Price target | `targetPrice` | Positive number in USD; omitted if missing or non-positive. |
| Pick or rebalance date | `addedOn` | `YYYY-MM-DD` in `America/New_York`. |
| Thesis or summary | `thesis` | At most 2000 characters. Short private paraphrase only; redacted for read-only agent-viewer sessions. |
| Sector | `sector` | GICS sector name. Vertex maps it to the sector ETF for the rotation quadrant. |
| Snapshot date | `asOf` | `YYYY-MM-DD` in `America/New_York`. Re-importing the same date replaces that snapshot atomically. |

## Endpoint inventory

Intentionally omitted from this public repository. Private subscription client details, credentials, and host paths stay strictly on the owner's private host.

## Refresh schedule

- **Automated host timer**: once per US trading weekday at 16:45 `America/New_York` (`Persistent=true`, `flock`-serialized, fail-closed, idempotent).
- **Manual route**: available anytime through `/pick-lists` or `bun run vertex:pick-lists`.

## Failure modes

| Failure | Behaviour |
| --- | --- |
| Document fails validation (bad symbol, duplicate symbol, >200 members, or missing `--sync-bucket` slug) | The importer stops before any HTTP request and exits with code 1 or 2. Nothing is stored. |
| Subscription auth or upstream fetch fails | The private host runner fails closed before staging or calling Vertex. Existing snapshots remain intact. |
| API key missing, read-only, or not an operator | `pickLists.import` and `pickLists.syncBucket` return 401/403; nothing is stored. |
| Same list and date imported twice | `pickLists.import` replaces that `(list, asOf)` snapshot in place; `pickLists.syncBucket` skips `baskets.update` when name and members are unchanged, preserving `baseDate`. |
| Another basket already owns `TMOBY` | `pickLists.syncBucket` returns HTTP 409 `CONFLICT` and leaves the existing basket untouched. |
| Ticker unknown to the price source | The screen marks the member `no_data` with the reason; the bucket and Buy Proposal report the state without guessing prices. |
| Macro Market Note already ingested | Two-layer deduplication (local state + remote `[moby:<slug>]` theme check + server-side `sha256` dedup) skips it with zero duplicates. |
