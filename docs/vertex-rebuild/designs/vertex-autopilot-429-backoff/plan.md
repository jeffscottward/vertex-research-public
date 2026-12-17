# Plan: Bounded Exponential Backoff for HTTP 429 in Vertex Autopilot Tick Runner

![Before vs after: Vertex Autopilot HTTP 429 bounded exponential backoff](./before-after.png)

- **Card:** `vertex-autopilot-429-backoff` (Firstmate tracker item)
- **Owner instruction:** 2026-12-16, owner Discord message (private) — add exponential backoff when `vertex-autopilot` hits HTTP 429 (`TOO_MANY_REQUESTS`).
- **Requirement class:** Implementation hardening (client-side reliability; preserves server-side rate-limit thresholds, oRPC contracts, and trading/risk isolation).
- **Bricks touched:** `scripts/lib` (new shared helper), `scripts/autopilot` (tick client + unit tests), `docs/vertex-rebuild/autopilot.md`.

## Problem

`infra/autopilot/vertex-autopilot.timer` fires every minute at `:00` (`OnCalendar=*-*-* *:*:00`, `AccuracySec=1s`), invoking `infra/autopilot/vertex-autopilot.service` (`Type=oneshot`). That unit runs `scripts/autopilot/tick.ts`, which sends one `POST /api/orpc/autopilot/campaigns/tick` with an `x-api-key` header (sourced from `VERTEX_AGENT_API_KEY`, an operator write key shared on QuantVPS with other scheduled clients such as `vertex-flow.timer` and `nautilus-worker`).

Currently, `scripts/autopilot/tick.ts` exits `1` on any non-2xx response with zero retries. When the key hits HTTP 429 (`TOO_MANY_REQUESTS`), the unit fails immediately even when the limit clears shortly after `:00` (for example, near the end of the 60 s inactivity window or during a transient proxy/edge throttle).

## Design

Add a reusable client helper `scripts/lib/http-429-backoff.ts` and wire it into `scripts/autopilot/tick.ts`.

1. **Retry scope (HTTP 429 only):**
   - Retry only when `response.status === 429`.
   - Non-429 `4xx` responses (`400`, `401`, `403`, `404`, `422`), `5xx` responses, and thrown network/stream errors fail immediately on attempt 1 with zero retries. Never retry `5xx` or transport errors here because an ambiguous failure after server work could duplicate a campaign tick.
   - Intermediate 429 responses that will retry release their body via `await response.body?.cancel()` instead of buffering an unbounded body. Only the final returned response reads `await response.text()`.
2. **Bounded exponential backoff + equal jitter + `Retry-After` (quiet-window safe):**
   - `infra/quant-vps/web/restart-when-idle.sh` requires `QUIET=30 s + POLL=5 s = 35 s` of idle web-app time (`infra/autopilot/units.test.ts`). With `AccuracySec=1s` and one campaign's default `tickSeconds = 20 s` (`packages/api/src/contracts/autopilot.ts`), completion must stay within `25 s` of `:00` (`60 - 35 = 25 s`), leaving `4 s` of retry budget.
   - Default policy (`AUTOPILOT_429_BACKOFF_POLICY`):
     - `maxRetries = 3` (at most 4 total attempts)
     - `baseDelayMs = 500`
     - `maxDelayMs = 2_000` (reachable on retry 3: `500 -> 1_000 -> 2_000` ms)
     - `maxTotalWaitMs = 4_000` (fits inside the 4 s slack so backoff + 1 s timer accuracy + 20 s slice leaves `>= 35 s` quiet margin)
   - Without a valid `Retry-After`, retry `r` (`0, 1, 2`) uses equal jitter `[0.5x, 1.0x]` of `Math.min(maxDelayMs, baseDelayMs * 2 ** r)` — producing `250–500 ms`, `500–1_000 ms`, and `1_000–2_000 ms` (`1.75–3.5 s` total across 3 retries).
   - `parseRetryAfterMs(value, nowMs)` supports non-negative delta-seconds (RFC 9110 integer seconds plus decimal seconds as an extension) and valid HTTP-date strings (clamped to `>= 0`). Negative, non-finite, or malformed values return `null` and fall back to exponential backoff.
   - **Fail-fast oversized `Retry-After`:** Following `packages/api/src/server/assistant-runtime.ts`, if a valid `Retry-After` exceeds `remainingBudgetMs`, abort immediately with zero sleep and zero retry (`exhaustedReason: "budget"`). Never sleep partially and fire an early RFC-9110-violating retry.
   - If `Retry-After` is `0` (or a past HTTP-date), skip `sleep` and retry immediately while still honoring `maxRetries` (3 retries max).
3. **Budget accounting & clock safety:**
   - Record `startedAt` via a monotonic clock (`performance.now`, injectable for tests) before attempt 1, while using epoch time (`Date.now`, injectable) only for HTTP-date `Retry-After` parsing.
   - Compute `consumedMs = Math.max(waitedMs, Math.max(0, monotonicNow() - startedAt))` and `remainingBudgetMs = Math.max(0, maxTotalWaitMs - consumedMs)` so neither backward skew nor mocked instant sleeps bypass the cap.
   - Exhaustion check order on 429: (a) `attempt > maxRetries` (`"retries"`), (b) `remainingBudgetMs === 0` (`"budget"`), (c) valid `retryAfterMs > remainingBudgetMs` (`"budget"`).
4. **Structured logs and secret-safe errors:**
   - Before each retry (including 0 ms retries), emit one single-line structured `stderr` notice with label, status `429`, attempt/maxAttempts, delay in ms, delay source (`"exponential"`, `"exponential-clamped"`, or `"retry-after"`), and remaining budget after reserving the delay.
   - Never print `VERTEX_AGENT_API_KEY` or request headers. On final HTTP errors, sanitize control characters (`\r`, `\n`, control bytes) in the 300-character body snippet and redact the configured API key if echoed by an upstream proxy. Non-429 errors keep `${label} returned HTTP ${status}: ${snippet}`.

## Alternatives Considered

1. **Dedicated agent API key per scheduled service (QuantVPS ops):** Eliminates shared-key 600-request collisions at the source (noted in `scripts/backtest-worker/nautilus-worker.ts`), but requires QuantVPS key provisioning and unit restarts, which are out of scope for this code-only card. Can follow separately.
2. **Server-side `Retry-After` header in `packages/api/src/server/operator-access.ts`:** Would let clients know exact lockout duration, but modifying auth/rate-limit middleware is out of scope for this card. The client helper already honors `Retry-After` when a server or proxy supplies it.
3. **Skip-to-next-minute (`exit 0` on 429, like `scripts/flow/tick.ts` does for 502/503/504):** Silently hides sustained rate-limit failures and violates the owner's explicit instruction to implement exponential backoff.
4. **Wire `scripts/paper-forward/tick.ts`, `scripts/price-alerts/tick.ts`, and `scripts/flow/tick.ts` in the same PR:** Those units run on different cadences (15 min / 5 min / 1 min with `TransientError` exit-0 semantics). Keeping this PR scoped to the reusable helper plus `scripts/autopilot/tick.ts` avoids unrequested blast radius while leaving the helper ready for future adoption.

## Risks & Limits

- **Better Auth 60 s inactivity limiter:** `@better-auth/api-key` (`packages/auth/src/server.ts:420`) allows 600 accepted requests and resets only after strictly `>60,000 ms` with zero accepted requests on that key, and `operator-access.ts` currently sends no `Retry-After`. A 4 s backoff recovers near-expiry windows (last accepted call ~56–60 s earlier) and short proxy/edge 429s without starving `restart-when-idle.sh`; a fresh 60 s shared-key lockout will exhaust the 3 retries cleanly and rely on the next `:00` tick.
- **No per-request `AbortSignal` timeout change:** `scripts/autopilot/tick.ts` relies on systemd `TimeoutStartSec=900` because valid multi-campaign ticks can run beyond 20 s; adding a short fetch timeout risks aborting healthy ticks and is kept out of scope.
- **Unmodified sibling parsers:** `scripts/backtest-worker/nautilus-worker.ts:464` keeps its own `retryAfterMs` helper (untouched in this PR).

## Detailed Implementation Plan

### Exported Contract (`scripts/lib/http-429-backoff.ts`)

```ts
export type BackoffPolicy = Readonly<{
  baseDelayMs: number;
  maxDelayMs: number;
  maxRetries: number;
  maxTotalWaitMs: number;
}>;

export type BackoffDelaySource =
  | "exponential"
  | "exponential-clamped"
  | "retry-after";

export type BackoffExhaustedReason = "budget" | "retries";

export type BackoffRetryEvent = Readonly<{
  attempt: number;
  delayMs: number;
  maxAttempts: number;
  remainingBudgetMs: number;
  source: BackoffDelaySource;
}>;

export type PostWith429BackoffOptions = Readonly<{
  backoff?: Partial<BackoffPolicy> | undefined;
  monotonicNow?: (() => number) | undefined;
  now?: (() => number) | undefined;
  onRetry?: ((event: BackoffRetryEvent) => void) | undefined;
  random?: (() => number) | undefined;
  sleep?: ((ms: number) => Promise<void>) | undefined;
}>;

export type PostWith429BackoffResult = Readonly<{
  attempts: number;
  exhaustedReason: BackoffExhaustedReason | null;
  remainingBudgetMs: number;
  response: Response;
  retryAfterMs: number | null;
  text: string;
  totalWaitMs: number;
}>;
```

- `AUTOPILOT_429_BACKOFF_POLICY: BackoffPolicy` = `{ baseDelayMs: 500, maxDelayMs: 2_000, maxRetries: 3, maxTotalWaitMs: 4_000 }`.
- `parseRetryAfterMs(value: string | null, nowMs: number): number | null`:
  - Trims `value`; empty returns `null`.
  - Matches `/^\d+(?:\.\d+)?$/u`: parses `Number(text)`, returns `null` if not finite, else `Math.min(Number.MAX_SAFE_INTEGER, Math.ceil(seconds * 1000))`.
  - Otherwise requires an alphabetic month/day token (`/[A-Za-z]{3}/u`) before calling `Date.parse(text)` (preventing numeric strings like `"-5"` or `"2026"` from parsing as dates), returning `null` if `NaN`, else `Math.max(0, parsed - nowMs)`.
- `clamp01(value: number)`: `Number.isFinite(value) ? Math.min(1, Math.max(0, value)) : 1`.
- `postWith429Backoff(post, url, init, options?)`:
  - Merges `options?.backoff` over `AUTOPILOT_429_BACKOFF_POLICY` (clamping non-negative finite integers/numbers? No extra speculative validation branches — defaults are always valid, callers pass valid non-negative numbers).
  - `attempt` starts at `1`. Sends `post(url, init)`.
  - If `response.status !== 429`: reads `const text = await response.text()`, returns `{ attempts: attempt, exhaustedReason: null, remainingBudgetMs, response, retryAfterMs: null, text, totalWaitMs: waitedMs }`.
  - If `response.status === 429`:
    1. If `attempt > policy.maxRetries`: reads `text`, returns `exhaustedReason: "retries"`.
    2. Computes `consumedMs = Math.max(waitedMs, Math.max(0, monotonicNow() - startedAt))` and `remainingBudgetMs = Math.max(0, policy.maxTotalWaitMs - consumedMs)`.
    3. If `remainingBudgetMs === 0`: reads `text`, returns `exhaustedReason: "budget"`.
    4. Computes `retryAfterMs = parseRetryAfterMs(response.headers.get("retry-after"), now())`.
    5. If `retryAfterMs !== null && retryAfterMs > remainingBudgetMs`: reads `text`, returns `exhaustedReason: "budget"` with `retryAfterMs` and `remainingBudgetMs` populated (zero sleep, fail fast).
    6. Otherwise determines `delayMs` and `source`:
       - If `retryAfterMs !== null`: `delayMs = retryAfterMs`, `source = "retry-after"`.
       - Else: `step = Math.min(policy.maxDelayMs, policy.baseDelayMs * 2 ** (attempt - 1))`, `jittered = Math.round(step * (0.5 + 0.5 * clamp01(random())))`. If `jittered > remainingBudgetMs`, `delayMs = remainingBudgetMs` and `source = "exponential-clamped"`, else `delayMs = jittered` and `source = "exponential"`.
    7. Cancels intermediate body (`await response.body?.cancel()`), calls `options?.onRetry?.({ attempt, delayMs, maxAttempts: policy.maxRetries + 1, remainingBudgetMs: Math.max(0, remainingBudgetMs - delayMs), source })`.
    8. If `delayMs > 0`: `await sleep(delayMs); waitedMs += delayMs`.
    9. Increments `attempt` and loops.
- `format429RetryLog(label: string, event: BackoffRetryEvent): string` (no trailing `\n`; callers append `\n`):
  - `${label} rate-limited (HTTP 429, attempt ${event.attempt}/${event.maxAttempts}); waiting ${event.delayMs}ms (source=${event.source}, remaining_budget=${event.remainingBudgetMs}ms)`
- `formatHttpError(label: string, result: PostWith429BackoffResult, redact?: string): string`:
  - Sanitizes `result.text.slice(0, 300)` by replacing `/[\x00-\x1f\x7f]+/gu` with `" "` (trimmed if needed? Keep exact replacement on control chars only so existing `"forbidden"` matches byte-for-byte!) and replacing `redact` (when provided and non-empty) with `"[REDACTED]"`.
  - If `result.exhaustedReason === null`: `${label} returned HTTP ${result.response.status}: ${snippet}`.
  - If `result.exhaustedReason === "retries"`: `${label} returned HTTP 429 after ${result.attempts} ${result.attempts === 1 ? "attempt" : "attempts"} (retries exhausted): ${snippet}`.
  - If `result.exhaustedReason === "budget"`:
    - When `result.retryAfterMs !== null && result.retryAfterMs > result.remainingBudgetMs`: `${label} returned HTTP 429 after ${result.attempts} ${result.attempts === 1 ? "attempt" : "attempts"} (backoff budget exhausted: retry-after ${result.retryAfterMs}ms > remaining budget ${result.remainingBudgetMs}ms): ${snippet}`.
    - Otherwise: `${label} returned HTTP 429 after ${result.attempts} ${result.attempts === 1 ? "attempt" : "attempts"} (backoff budget exhausted): ${snippet}`.

### Phased Execution & Checkpoints

- **Phase 1 — Shared helper (`scripts/lib/http-429-backoff.test.ts` → `scripts/lib/http-429-backoff.ts`):**
  1. Write failing unit tests covering: 200 pass-through; 429 exponential equal-jitter recovery (including `random()` `< 0`, `> 1`, `NaN`); numeric `Retry-After` (integer, decimal, `0`) and HTTP-date `Retry-After` (future, past); invalid/negative/non-finite `Retry-After` fallback; oversized `Retry-After > remainingBudgetMs` fail-fast with 0 sleeps; `exponential-clamped` delay; `maxRetries` exhaustion (`0` singular and `3` plural); budget exhaustion via cumulative sleep, monotonic elapsed clock, backward clock skew, and `maxTotalWaitMs: 0`; intermediate `response.body === null` and non-null body cancel; non-429 4xx (`400`, `401`, `403`, `404`) and `503` immediate failure; network throw immediate failure; `onRetry` omitted; default `sleep` (fake timers) and default clocks; `format429RetryLog` and `formatHttpError` (300-char truncation, control-char sanitization, key redaction).
  2. Implement `scripts/lib/http-429-backoff.ts`.
  3. Checkpoint: `pnpm exec vitest run --config vitest.config.ts --project operations --coverage scripts/lib/http-429-backoff.test.ts` passes with 100% statements, branches, functions, and lines.

- **Phase 2 — Autopilot tick wiring (`scripts/autopilot/tick.test.ts` → `scripts/autopilot/tick.ts`):**
  1. Extend `AutopilotTickIo` with optional `backoff?: Partial<BackoffPolicy> | undefined`, `monotonicNow?: (() => number) | undefined`, `now?: (() => number) | undefined`, `random?: (() => number) | undefined`, `sleep?: ((ms: number) => Promise<void>) | undefined`.
  2. Wire `postWith429Backoff` in `scripts/autopilot/tick.ts`, writing `${format429RetryLog("autopilot tick", event)}\n` to `io.stderr`, throwing `new Error(formatHttpError("autopilot tick", result, apiKey))` when `!result.response.ok`, and parsing `JSON.parse(result.text)` on success. Update top-of-file comment. (`scripts/vertex-autopilot-tick.ts` stays unchanged.)
  3. Add unit tests in `scripts/autopilot/tick.test.ts` (constructing fresh `Response` per call) covering: 429 exponential recovery, numeric `Retry-After` recovery, oversized `Retry-After` fail-fast, retry exhaustion error with attempt count, immediate 400/401/403 failure, and secret redaction/non-leakage.
  4. Checkpoint: `pnpm exec vitest run --config vitest.config.ts --project operations --coverage scripts/lib/http-429-backoff.test.ts scripts/autopilot/tick.test.ts` passes at 100% across all four metrics.

- **Phase 3 — Documentation & Repository Gates:**
  1. Update `docs/vertex-rebuild/autopilot.md` (`Updated:` header and Scheduler section) to document the bounded HTTP 429 exponential backoff (`maxRetries: 3`, equal-jittered `500–2000 ms` steps, `4 s` total wait cap preserving the `>=35 s` quiet window, `Retry-After` fail-fast when exceeding budget, 429-only scope).
  2. Keep `docs/vertex-rebuild/designs/vertex-autopilot-429-backoff/{plan.md,before-after.svg,before-after.png}` in sync.
  3. Run `bun run verify:prepush` (includes `format:check`, `lint`, `lint:markdown`, `lint:knip`, `typecheck`, `docs:check`, `test:unit`, `test:contract`, `test:operations`) and targeted `--coverage` verification without modifying `scripts/ci/coverage-baseline.json`.
  4. Open PR on `jeffscottward/vertex-research-public`, run fresh-context code review at exact HEAD, ensure `ci-gate` passes, and merge via `scripts/merge-pr`.

### Out of Scope

- Restarting or deploying `vertex-autopilot` or any systemd unit on QuantVPS (file a separate planned `Risk: service-deploy` card after PR merge if QuantVPS rollout is needed).
- Changing server-side rate-limit settings (`packages/auth/src/server.ts`, `packages/api/src/server/operator-access.ts`).
- Refactoring `scripts/backtest-worker/nautilus-worker.ts`, `scripts/flow/tick.ts`, `scripts/paper-forward/tick.ts`, or `scripts/price-alerts/tick.ts`.
- Any changes to orders, arming, risk gates, or live trading.
