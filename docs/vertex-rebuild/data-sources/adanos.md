# Data source: Adanos Market Sentiment API

Updated: 2026-12-02. Status: **rights reviewed (Free/Hobby non-commercial personal research permitted); adapter and read-only CLI ready, disabled by default; paid plans remain an owner cost decision**. Card `vertex-tool-adanos-sentiment`.

Adanos Market Sentiment API (Adanos Software GmbH, Berlin) provides aggregated stock and crypto attention, buzz score, trend, and directional sentiment across Reddit, X/Twitter, financial news, and Polymarket. This review follows shortlist item #4 in [best-of-algorithmic-trading](best-of-algorithmic-trading.md).

Research context only for US equity and ETF dossiers and market notes. No order, broker, risk, or arming path is wired.

## Primary sources reviewed

Read on 2026-12-02 from public vendor pages without an account login or live API data call:

| Source | URL | Observed version / date |
| --- | --- | --- |
| Terms of Service | <https://adanos.com/terms> | Last updated: November 18, 2026 |
| Pricing | <https://adanos.com/pricing> | Read 2026-12-02 |
| Privacy Policy | <https://adanos.com/privacy> | Read 2026-12-02 |
| OpenAPI 3.1.0 specification | <https://api.adanos.com/openapi.json> | API `1.56.1`; license `MIT (OpenAPI document only)` |
| Agent documentation | <https://api.adanos.com/llms.txt> | Read 2026-12-02 |
| Robots policy | <https://api.adanos.com/robots.txt> | `User-agent: *`, `Allow: /`, `Disallow: /auth/`, `Disallow: /internal/` |

Origin note: `https://api.adanos.org/docs/` redirects to `https://api.adanos.com/docs`, and the OpenAPI spec lists `https://api.adanos.com` as the primary production server (`https://api.adanos.org` is legacy). Vertex binds `https://api.adanos.com` directly because the provider `Transport` port refuses HTTP redirects.

## Terms of Service review

Quoted from `https://adanos.com/terms` (Last updated: November 18, 2026):

| Section | Clause (quoted) | Effect on Vertex |
| --- | --- | --- |
| 4.3 Key Security | "Your API key is confidential. ... You must not sell, publicly disclose or transfer a key to an unrelated third party." | API key lives only in `ADANOS_API_KEY` (never in browser code, logs, or public repos) and is sent only in the `X-API-Key` header. |
| 4.4 User Account | "You may not keep several accounts to get around the limits of a plan." | One account and key only; no multi-account rotation. |
| 5.1 Free and Hobby | "Free and Hobby plans are limited to non-commercial use. This includes personal research, academic or educational work, private tools and a private automated trading or research bot used solely with your own capital. Permitted private-bot activity includes development, PAPER trading, SHADOW operation, pre-live testing, historical replay, backtesting, unattended polling within published limits and private live trading." | Vertex's private personal research and own-capital workflow is explicitly permitted under both Free ($0/mo) and Hobby ($29/mo) plans. No paid commercial tier is required for private research context. |
| 5.2 Commercial Use | "A Professional plan is required where API Data or the Service is used in a product or service offered to others, to sell signals or reports, to manage or advise on third-party money, for customer-facing functionality, for redistribution, or within a business in connection with revenue-generating operations." | Do not expose Adanos data to third parties or publish it in public dashboards or repositories. |
| 6.2 Local Storage and Historical Use | "You may cache and durably store lawfully obtained API Data to the extent reasonably necessary for your permitted internal use, including analysis, replay, backtesting, PAPER or SHADOW validation, audit, provenance and reproduction of past decisions. A plan's historical query window is an access limit and is not, by itself, a client-side deletion deadline. You should minimize storage of Source Content and Raw Mention Data and retain only the fields and duration reasonably necessary for the permitted purpose." | Local private storage under `<repo root>/private/` (git-ignored, mode `0600`) is permitted for Aggregated Data. The adapter strips third-party Source Content arrays (`top_mentions`, `top_tweets`, `top_authors`) by default to honor minimization. |
| 6.4 No Substitute or Redistribution | "Unless we expressly agree otherwise in writing, you must not sell, sublicense, publish or redistribute API Data as a data feed; expose Source Content or Raw Mention Data to unrelated third parties; or use stored data to create a competing or materially substitutable service." | Never commit live Adanos responses or Source Content to `vertex-research-public`. All repository tests use synthetic dummy payloads (`AAAA`, `BBBB`). |
| 7 Customer Input | "Do not submit unlawful content, credentials, payment-card data, special-category personal data or confidential third-party information unless the intended endpoint and a separate written agreement expressly support that processing." | `POST /sentiment/v1/analyze` is excluded from the adapter (also Professional-only). No outbound user text is sent. |
| 8 Quotas, Historical Windows and Technical Limits | "Free: 250 requests per month, 100 requests per minute and up to 30 days of historical queries. Hobby: 250,000 requests per month, 1,000 requests per minute and up to 90 days of historical queries. Professional: 2,500,000 requests per month, 1,000 requests per minute and up to 365 days of historical queries." | Adapter enforces one request per capture, `RateBudget` cooldown on HTTP 429/5xx, and zero automatic retries. CLI surfaces `X-RateLimit-*` headers. |
| 12 Third-Party Sources | "Source Content originates from third parties and remains subject to applicable law and the rights of the relevant platforms, publishers, market operators, authors and other rights holders." | Keeping only Aggregated Data avoids storing third-party social posts and headlines. |
| 13.1 No Financial Advice | "The Service provides information and automated analysis, not financial, investment, legal or tax advice." | Research context only; never authorizes trades, sizing, or arming. |
| 13.2 Accuracy and Restatement | "Historical values can change when late source items arrive, filters or mappings are corrected, or models and aggregation methods are improved. Unless expressly stated, the Service is not an immutable point-in-time archive." | Treat Adanos history as restatable context (look-ahead caveat for historical backtests). Capture limitations record this explicitly. |
| 17.3 Data After Termination | "You may retain lawfully obtained Aggregated Data already incorporated into internal historical records for audit, compliance, reproduction of past decisions and backtesting. ... Unless applicable law requires longer retention or Adanos agrees otherwise in writing, you must delete retained Raw Mention Data and Source Content within thirty (30) days after termination." | Default Source Content stripping avoids accumulating 30-day termination deletion liabilities; `--include-source-content` marks that obligation explicitly in the output envelope. |
| 19 Governing Law | "These Terms are governed by German law." | Berlin, Germany jurisdiction for business users; mandatory consumer protections unaffected. |

## Plans and owner cost gate

| Plan | Monthly price | Yearly price | Quota / month | Burst / min | History window | Commercial use | Extra Pro endpoints |
| --- | --- | --- | --- | --- | --- | --- | --- |
| Free | $0 (no card) | $0 | 250 | 100 | 30 days | No (personal research & own-capital bot permitted) | No (41 base endpoints) |
| Hobby | $29/mo | $290/yr | 250,000 | 1,000 | 90 days | No (personal research & own-capital bot permitted) | No (41 base endpoints) |
| Professional | $299/mo (excl. VAT) | $2,990/yr (excl. VAT) | 2,500,000 | 1,000 | Up to 365 days (Reddit stocks; others shorter) | Yes | Yes (47 endpoints: raw `/mentions` + `/sentiment/v1/analyze`) |

**Owner cost gate:** No paid plan is purchased or required to validate this integration. The $0 Free plan covers low-volume ad-hoc dossier and market-note checks once the owner creates a free key at <https://adanos.com/register> and sets `ADANOS_API_KEY` locally. Upgrading to Hobby ($29/mo) or Professional ($299/mo) is a new paid cost and requires explicit owner approval.

## Endpoint surface

The adapter (`services/research/providers/adanos.py`) implements the 35 read-only Free/Hobby US-equity endpoints across the four stock platforms (`reddit`, `x`, `news`, `polymarket`) behind `ProviderClient`, `Transport`, `RightsPort`, and `RateBudget`:

| Endpoint kind | Path template | Platforms | Response shape | Key parameters |
| --- | --- | --- | --- | --- |
| `stock-sentiment` | `/{platform}/stocks/v1/stock/{ticker}` | `reddit`, `x`, `news`, `polymarket` | JSON object | `ticker` (path), optional `from`, `to` |
| `compare` | `/{platform}/stocks/v1/compare` | `reddit`, `x`, `news`, `polymarket` | JSON object (`stocks`) | `tickers` (1-10 CSV), optional `from`, `to` |
| `market-sentiment` | `/{platform}/stocks/v1/market-sentiment` | `reddit`, `x`, `news`, `polymarket` | JSON object | optional `from`, `to` |
| `trending` | `/{platform}/stocks/v1/trending` | `reddit`, `x`, `news`, `polymarket` | JSON array | optional `from`, `to`, `limit` (1-100), `type` (`stock`/`etf`/`all`), `source` (`news` only) |
| `trending-sectors` | `/{platform}/stocks/v1/trending/sectors` | `reddit`, `x`, `news`, `polymarket` | JSON array | optional `from`, `to`, `limit` (1-100), `source` (`news` only) |
| `trending-countries` | `/{platform}/stocks/v1/trending/countries` | `reddit`, `x`, `news`, `polymarket` | JSON array | optional `from`, `to`, `limit` (1-100), `source` (`news` only) |
| `search` | `/{platform}/stocks/v1/search` | `reddit`, `x`, `news`, `polymarket` | JSON object (`results`) | `q` (2-50 chars), optional `limit` (1-50) |
| `stats` | `/{platform}/stocks/v1/stats` | `reddit`, `x`, `news`, `polymarket` | JSON object | none |
| `stock-explain` | `/{platform}/stocks/v1/stock/{ticker}/explain` | `reddit`, `x`, `news` (not in OpenAPI for `polymarket`) | JSON object | `ticker` (path) |

### Explicitly excluded endpoints (fail-closed `unsupported-capability`)

- `GET /reddit/stocks/v1/trending/subreddits/tickers`: Reddit subreddit-by-ticker matrix endpoint (36th non-health Free/Hobby stock endpoint); excluded to keep the four platforms on a uniform research surface.
- All `/stock/{ticker}/mentions` endpoints: Professional-only ($299/mo) and return bulk third-party Raw Mention Data with heightened minimization and 30-day termination deletion obligations (Terms Sections 6.2 & 17.3).
- `POST /sentiment/v1/analyze`: Professional-only ($299/mo) and transmits outbound Customer Input (Terms Section 7).
- All `/reddit/crypto/v1/*` endpoints: Vertex trades defined-risk US equity options, not crypto.
- Any order, account, broker, or execution endpoint: none exist on Adanos and none can be wired here.

## Local CLI usage (opt-in, disabled by default)

From `services/research`, with `ADANOS_API_KEY` set in the environment:

```sh
python -m providers.adanos_cli stock-sentiment --platform reddit --ticker AAPL
python -m providers.adanos_cli compare --platform news --tickers AAPL,MSFT --from 2026-11-15 --to 2026-11-22
python -m providers.adanos_cli market-sentiment --platform polymarket
python -m providers.adanos_cli trending --platform x --limit 10 --asset-type etf
python -m providers.adanos_cli stock-sentiment --platform news --ticker NVDA --out ../../private/adanos/nvda.json
```

Safety defaults enforced by `services/research/providers/adanos_cli.py`:

- One CLI invocation executes at most one HTTP request with no automatic retry and no redirect following.
- Missing sentiment fields remain `null` (Python `None`), never `0`.
- `top_mentions`, `top_tweets`, and `top_authors` are omitted unless `--include-source-content` is explicitly passed.
- Output containing the `ADANOS_API_KEY` value is blocked (`EXIT_GUARD`).
- `--out` must resolve strictly inside `<repo root>/private/` (git-ignored) and is written with permissions `0600`.
- `ADANOS_API_BASE_URL` may optionally override the default `https://api.adanos.com` origin for local/staging mirrors; it must be a bare HTTPS origin with no path, query, or credentials.

## Failure modes

| Failure | Behavior |
| --- | --- |
| Adapter `enabled=False` (default) | Returns `Unavailable("disabled")` before touching `Transport` or `RateBudget`. |
| Missing or denied `RightsPort` decision | Returns `Unavailable("rights-denied-expired-or-revoked")`; zero HTTP calls made. |
| Missing `ADANOS_API_KEY` | CLI exits `2` (`EXIT_USAGE`) with zero HTTP calls made. |
| HTTP 429 or 5xx | Records `RateBudget` cooldown (using `Retry-After` bounded by config) and returns `Unavailable`; zero automatic retries. |
| HTTP 401 or 403 (invalid key or lookback > plan window) | Returns `Unavailable("provider-access-denied")` with status code and rate headers; no entitlement inferred. |
| HTTP 3xx redirect or forged path segment | Refused at transport/boundary; never followed. |
| Unexpected payload shape or missing required fields | Returns `Unavailable("unexpected-provider-shape")` or `Unavailable("invalid-response")`; missing data is never coerced to zero. |
