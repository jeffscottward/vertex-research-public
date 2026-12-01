# Plan: Unified Vertex System Status Page

![Before vs after: unified System Status Page](../../system-status-before-after.svg)

Review: [goldfish_review_report.md](goldfish_review_report.md); drift check: [2026-11-29_DRIFT_REPORT.md](2026-11-29_DRIFT_REPORT.md).

This is an as-built design. It was written after the implementation, and rewritten after review rounds 1 and 2, to describe the code as it is. The alternatives were also written after the code.

## Glossary

- Vertex: the product of this repository, a research and trading control application. Portal: the signed-in part of its web application. Control plane: the web application and its PostgreSQL database.
- QuantVPS: the execution host. It publishes a status document that lists its containers.
- Rig: the compute host that runs the trading-engine units as systemd timers. It pushes a status document of these units.
- IBKR gateway: the broker gateway. IBKR monitor: a read-only service that reports the state of the gateway.
- OpenBB: the research data ingestion. QuantData: the provider of options and flow data. ntfy: the push service that delivers alerts.
- Service: one of the 15 rows that the page shows for a part of the system. Sub-item: one container, engine unit, recorded issue or read inside a service.
- Governed record: a record in PostgreSQL that a Vertex workflow owns, for example a backtest run. Record type: one of the ten governed record summaries on the page. The contract names them `entities`.
- Collector: a scheduled job that reads a provider and records its result in PostgreSQL. Probe: one read that the server runs for a request to this page.
- Operator: an active, email-verified user on the operator list of the server.
- Agent viewer: a user on the agent viewer list. The session can read operator views and cannot call a procedure that writes.
- Wired: the repository or the setting is present in the server context of the request.
- Capability projection: the on or off values that the server derives from `capabilities.yaml`.
- Lab: the part of the web application that renders pages with fixture data and no network call.
- Card: an entry of the job tracker. The cards that this document names are not files in the repository.

## Problem

Before this change, an operator had to open several portal pages to learn whether Vertex was healthy. No page gave one answer.

- Feed health and open alerts were on the Connections page (`/connections`).
- QuantVPS container health and deployment requests were on the Deployments page (`/deployments`), rig engine units on the Engines page (`/engines`), and the IBKR gateway state on the Portfolio page (`/portfolio`).
- The record types were on eight pages: `/agents`, `/papers`, `/library`, `/backtest-runs`, `/autopilot`, `/optimizations`, `/price-alerts` (price alerts and signal alerts) and `/drafts`. Deployment requests are a view of the Deployments page.
- No page showed the freshness of the stored price series or the capability switches.

An operator who checked only some of these pages could miss an outage on another one.

## Goals

1. Show one overall state and one headline for all services.
2. Show each service with a state, a reason, a next step and, when a detail page exists, a link to it.
3. Show the counts of each record type with a link to its page.
4. Never show a healthy state or a number for something that was not read.
5. Keep the page useful when one upstream, one repository or the request itself fails or does not answer.
6. Reuse the existing read functions and repositories for every read. Add no write, no table and no new service. This goal covers the reads only. The state rules of the containers, engine units and the IBKR gateway are shared with three detail pages (see "Services").

## Alternatives Considered

1. Extend the Connections page. Not chosen. Its contract describes market feeds and alert delivery, and a scheduled alert check uses the same evaluation. Containers, engine units, broker state and ten record types would change the meaning of that contract.
2. Let the browser call each existing endpoint and combine the answers. Not chosen. The state rules would run in page code where no test of the API covers them, and each partial failure would need its own handling in the page.
3. A scheduled collector that stores status rows in PostgreSQL. Not chosen. It needs a table, a migration and a timer, and the page would show data as old as the last run. No measured load problem asks for it.
4. An external status-page service. Not chosen. It adds a vendor and a credential, stores internal service names outside the system, and cannot read the governed records without a new export path.
5. Count-by-status methods on the repositories. Not chosen in the first change, which marked a limited list read as capped. Done since in follow-up card `vertex-status-exact-record-counts` ([its plan](../vertex-status-exact-record-counts/plan.md)): every record type now has exact totals, and the `capped` flag is gone.
6. A server cache or one shared in-flight request for all callers. Declined for now. The callers are the operators and the agent viewers, and each visible tab sends at most one timed request each minute. A cache needs a rule for how old an answer may be, and the page states its check time as the time of the evidence. The follow-up card `vertex-status-exact-record-counts` made the reads narrower instead: one request runs 26 statements, not 82.
7. Leave out the record types that have no failure signal (research papers, strategies, optimization runs, price alerts, signal alerts). Not chosen. The request is one page for all services and all record types. These rows show a count, and they show "Not read" when their query fails.

Chosen design: one read-only oRPC procedure. The server runs the existing reads as isolated probes with a deadline and reduces each result to status fields. One pure function turns the probe results into the response. The page shows that response and never fills a gap with a default.

## Design

### Interface

- Route `GET /system-status/overview`, operation id `systemStatus.overview`, in `packages/api/src/contracts/system-status.ts`. The input is a strict empty object.
- Output: `checkedAt`, `overall` (`state`, `headline`, `counts` for each service state, `entityTotals`), up to 24 `services` and up to 16 `entities`. All objects are strict.
- A service has `id`, `name`, `group`, `state`, `reason`, `nextStep`, `href` (nullable), `since` (nullable), up to 8 `metrics` and up to 120 `subItems`.
- A record type has `id`, `name`, `group`, `state`, `summary`, `href`, `updatedAt` (nullable), up to 12 `breakdown` entries, and the counts `total`, `active`, `attention` and `failed`. Each count is null when the type was not read. A breakdown entry with the count zero is not sent.
- `entityTotals` sums the record types that were read. `failed` counts records. `unreadTypes` counts the types whose query failed. Every count is exact: no read has a row limit.
- `href` is a relative portal path. A value that starts with `//` or names another site fails validation. `href` is null for a service that has no detail page: `postgres-storage`, `price-freshness` and the four capability rows.
- `since` is the start of the current state as the source reports it. It is null when the source reports no start. A snapshot time, the time of the newest record and the time of the last failure are metrics or text, not `since`. `updatedAt` is the newest record time that was read. The time of the request is never used in place of a source time.
- Declared errors: `BAD_REQUEST` (400), `UNAUTHORIZED` (401), `FORBIDDEN` (403). `BAD_REQUEST` documents the answer of the input check; the handler does not throw it. The contract declares no storage error, because a failed probe is a state inside a 200 response.
- Evidence: the tests of `packages/api/src/contracts/system-status.test.ts`, listed in "Testing".

### State meanings

| Kind | State | Meaning | Label on the page |
| --- | --- | --- | --- |
| Service | `operational` | A probe answered, or recorded collector results exist, and they report no problem. | Operational |
| Service | `degraded` | The probe or the records report a partial problem, or a storage read for this service failed. | Degraded |
| Service | `outage` | The source reports the service down, or its status endpoint did not answer. The reason text says which one. | Outage |
| Service | `not_probed` | The service is configured or switched on, and this page has no check for it. | Not probed |
| Service | `idle` | The source answered and reports nothing to run, no record, or no record in the last 96 hours. | Idle |
| Service | `unconfigured` | The setting is absent, the repository is not wired, or the capability is switched off. | Not configured |
| Record type | `healthy` | Records were read; none failed in the last 24 hours and none waits for a person. The label claims no activity, and its tone is neutral. | Read |
| Record type | `attention` | At least one record waits for a person. | Needs review |
| Record type | `failed` | At least one record failed in the last 24 hours. | Failures (24h) |
| Record type | `unread` | The query failed or did not answer in time. All counts are null. | Not read |
| Record type | `idle` | The query answered with zero records. | Empty |
| Record type | `unconfigured` | The repository is not wired. All counts are null. | Not configured |
| Overall | `operational` | No service is in outage or degraded, and at least one service is operational. | Probed services operational |
| Overall | `degraded` | A service is degraded, or no service is confirmed operational. | Degraded |
| Overall | `outage` | At least one service is in outage. | Service outage |

### Services

The response lists 15 services. In each row the first rule that matches gives the state. After these rules, a service is raised to `degraded` when one of its sub-items is `degraded` or `outage` and the service itself is neither; its reason then starts with the count of sub-items that report a problem, and its next step points to the details of the row.

| Service id | Group | Source | Link | State rule |
| --- | --- | --- | --- | --- |
| `postgres-storage` | control_plane | The results of the nine record reads below. No extra query. | None | `outage` when at least one read failed and none answered. `degraded` when some failed and some answered. `unconfigured` when no repository is wired. Else `operational`. |
| `alert-delivery` | control_plane | The ntfy setting, and the pending delivery state of the connectivity monitor and of the price freshness monitor. | `/connections` | `unconfigured` without the ntfy setting. `degraded` when a monitor records a failed delivery or its delivery state was not read. Else `not_probed`: the page sends no test message. |
| `openbb-sources` | control_plane | The schedule evaluation of the OpenBB and Smart Money sources. | `/connections` | `unconfigured` when the OpenBB repository is not wired. `degraded` when the read failed or a monitored source is overdue. Else `operational`. |
| `price-freshness` | control_plane | The stored price freshness read. | None | `unconfigured` when a store is not wired. `degraded` when the read failed or a series is behind its session budget. Else `operational`. |
| `quantvps-stack` | execution_infra | The QuantVPS deployment status document. | `/deployments` | `unconfigured` without a status URL. `outage` when the fetch failed or a container is in outage. `degraded` when the snapshot is stale. `degraded` when the v2 document was not read and v1 was used. `idle` when the snapshot lists no container. Else `operational`. |
| `feed-quantdata`, `feed-openbb`, `feed-ibkr-history` | market_feeds | The connectivity health read: stored collector results, by provider. Each feed counts its own records: the flow records of its provider, or the OpenBB runs. | `/connections` | `degraded` when the read failed. `unconfigured` when the repository of the feed is not wired. `not_probed` when the result has no entry for the provider. Then by provider status: `unconfigured`, `outage` for a failed credential, `degraded`. `idle` when the feed has no record of its own. `idle` when its newest record is older than 96 hours or has no readable time. Else `operational`. |
| `feed-ibkr-monitor` | market_feeds | The IBKR monitor snapshot. | `/portfolio` | `unconfigured` without the monitor URL. `outage` when the fetch failed. Then four steps of the Portfolio page: `outage` for an account mode mismatch, `degraded` while the gateway connects, `outage` when the gateway is disconnected, `degraded` when the last IBKR data is stale (a missing or unreadable data time counts as stale). Then one step of this page only: `degraded` when no account mode is stated. Else `operational`. |
| `feed-portfolio-monitor` | market_feeds | The portfolio snapshot setting only. | `/portfolio` | `not_probed` when the setting is present. Else `unconfigured`. |
| `rig-engines` | engines_timers | The rig engine status document. | `/engines` | `unconfigured` without the status URL. `outage` when the fetch failed or a unit failed. `degraded` when the push is stale. `degraded` when a timer is off. `idle` when the document lists no unit. Else `operational`. |
| `capability-ai`, `capability-email`, `capability-analytics`, `capability-telemetry` | capabilities | The capability projection. | None | `not_probed` when the capability is on. Else `unconfigured`. |

Sub-item rules and the shared rules (`packages/api/src/service-health.ts`), with the detail page of each shared rule:

- QuantVPS container (Deployments page): `outage` when the container is missing, not running, killed for memory, or its health check reports unhealthy. Else `operational`. The restart count and the count of log error lines are metrics. They do not change a state. The row sums each over the containers whose value was read and says how many: "N in K of M containers reporting" and "N in K of M logs read". When no container reports the value, the row prints "Not reported" and "No log read", never 0.
- Rig engine unit (Engines page), in this order: `outage` when the unit failed or its last result is not a success; `operational` when it runs now; `degraded` when its timer is off; else `operational`.
- IBKR gateway (Portfolio page): the four steps named in the table row are the steps of that page, in the same order. That page has no step for a missing account mode. This page adds it.
- Recorded feed issue: `outage` for a failed credential, else `degraded`. Every issue of the connectivity result is a sub-item of exactly one feed.
- Record read in `postgres-storage`: `operational` when the query answered, `outage` when it failed, `unconfigured` when the repository is not wired.
- Alert outbox in `alert-delivery`: `degraded` for a failed delivery or a failed state read, else `not_probed`. The connectivity outbox is `unconfigured` when the alert state repository is not wired. The price freshness outbox is `unconfigured` when the market bars store, the daily series store or the alert state store is not wired. Open alert keys are a metric, because an open alert is a statement about a feed.
- Overdue OpenBB source in `openbb-sources` and stale price series in `price-freshness`: each is a sub-item with the fixed state `degraded`. A stale series has no `since`.
- `since`: of the 15 services, only `feed-ibkr-monitor` has one, the start of the gateway state, and only while the gateway state alone decides the row (connecting, disconnected). For a mode mismatch, stale data, a missing mode or a live gateway in order the row has no `since`, because that state or its end can come after the gateway start; the metric "Gateway state since" always holds the start of the gateway state. `quantvps-stack` and `rig-engines` show the snapshot time as the metric "Snapshot time". A record feed shows the metrics "Newest record" and "Last failure", and each issue sub-item starts its text with the time of the last failure. A feed with records and no readable record time says so in its reason. Sub-items with `since`: a container that does not run (its stop), an engine unit that runs now (its last run) and an overdue OpenBB source (the time it became overdue). A running container has no `since` and names its start in the detail ("Running since …"), because Docker reports no time for a healthcheck change or an OOM kill. An engine unit that failed or is in order has no `since` and names its last exit or last run in the detail, because that is the time of one run and not the start of the state. A timer that is off has no `since`.

The connectivity health read returns stored results of the collectors. It calls no provider, sends no alert and writes no state. The scheduled alert check is a different procedure. Thresholds are in the "Constants" table of the implementation section. The container rule, the engine unit rule and the gateway rule are one shared function each in `packages/api/src/service-health.ts` (`containerHealth`, `engineUnitHealth`, `ibkrGatewayHealth`). This page and the Deployments, Engines and Portfolio pages call the same function (follow-up card `vertex-status-shared-health-rules`, done 2026-11-29). Evidence: the service groups of `packages/api/src/system-status.test.ts` ("service list", "PostgreSQL reads", "alert delivery", "OpenBB schedules and price freshness", "QuantVPS containers", "rig engine units", "recorded feeds", "IBKR monitor", "rows without a probe").

### Record types

The response lists ten record types from nine repository calls. State precedence: `unconfigured` when the repository is not wired; `unread` when the query failed; then `failed` when the failed count is above zero; then `attention`; then `idle` when the total is zero; else `healthy`.

| Record type id | Source call | Statements | Fields that enter the evaluator | Active | Needs review | Failed |
| --- | --- | --- | --- | --- | --- | --- |
| `agent-tasks` | `agentOps.summary()` | 4 (shared) | Count for each task status, failures in the last 24 hours, time of the newest event | Running and queued | `needs_review` and `blocked` | Failures in the last 24 hours |
| `research-papers` | The same summary | (shared) | Count for each paper stage | Papers without a verdict | Never | Never |
| `strategies` | `strategyLibrary.countByStatus(since)` | 1 | Count and newest update time for each status | `paper` and `live_candidate` | Never | Never |
| `backtest-runs` | `backtestRuns.countByStatus(since)` | 1 | Count, newest time (finish, else start, else creation) and count since the window start for each status; comparison runs left out, as in the list | Running and queued | Never | `failed` runs whose time is in the last 24 hours |
| `deployment-requests` | `deploymentRequests.countByStatus(since)` | 1 | Count and newest update time for each status | `approved` | `requested` | Never |
| `autopilot-campaigns` | `autopilot.countCampaignsByStatus(since)` | 1 | Count, newest update time and count since the window start for each status | `running` | Never | `failed` campaigns updated in the last 24 hours |
| `optimization-runs` | `optimizationRuns.totals()` | 1 | Run count, stored trial count, newest creation time | 0 | Never | Never |
| `price-alerts` | `priceAlerts.countActive(operatorEmails)` | 1 | Count and newest time (last check, else creation) of the active rules of operators | All rules | Never | Never |
| `signal-alerts` | `signalAlerts.countActive(operatorEmails)` | 1 | Count, recorded fires and newest time (last fire, else last check, else creation) of the active rules of operators | All rules | Never | Never |
| `golive-drafts` | `goLiveDrafts.listDrafts({ tradingDay })` | 1 | The drafts of one session day, counted on the server: state, one time (decision, else creation) | `approved` | `proposed` | Never |

- `since` is the start of the 24-hour failure window: the request time minus 24 hours (`SYSTEM_STATUS_RECORD_WINDOW_MS`).
- `total` is the exact number of records: the sum of the counts of every status. No read has a row limit, so no total is a lower bound and the page prints no plus sign.
- A breakdown line with the count zero is removed. A record type with zero rows gets a fixed empty summary.
- A failed backtest run or campaign older than 24 hours stays in the total and in a neutral breakdown line "Failed (older)": the failed count of the status minus the count in the window.
- The go-live drafts are read for the session day of the draft queue: today before 16:00 New York time on a trading day, else the next trading day.
- `research-papers` has no `updatedAt`, because the summary reads no paper time.
- A failed agent summary read makes `agent-tasks` and `research-papers` both `unread`. It is one failed read in `postgres-storage` and is never counted as a failed record.
- Evidence: groups "record types", "record types that were not read" and "exact counts" of `packages/api/src/system-status.test.ts`; groups "exact counts" and "go-live session day" of `packages/api/src/system-status-server.test.ts`; `packages/db/src/server/record-counts.test.ts` (query shape) and `tests/integration/database/record-status-counts.test.ts` (the SQL on real Postgres).

### Overall state and headline

The overall state reads services only. The first rule that matches applies.

1. A service is in `outage`: overall `outage`. Headline: "N services in outage:" and up to three names.
2. A service is `degraded`: overall `degraded`. Headline: "N services degraded:" and up to three names.
3. No service is `operational`: overall `degraded`. Headline: "No service is confirmed operational: N not probed, M not configured".
4. Else overall `operational`. Headline: "All N probed services operational", or "The 1 probed service is operational". It adds "; M not probed" when M is above zero, and "; K failed records in the last 24 hours" when K is above zero.

Record outcomes never change the overall state. A failed record query already shows in `postgres-storage`. Evidence: group "overall rule" of `packages/api/src/system-status.test.ts`.

### Failure isolation and deadlines

- The server runs 15 probes: six service probes and nine record reads. A source that is not wired is reported as not configured without a call. A probe never throws to the handler. A failure becomes the state of its own service or record type, and the request still answers 200.
- Each probe has a deadline of 12 s, an Effect timeout. A probe that does not settle is reported as failed with the fixed text of the probe and the words "no answer within 12 s". The deadline stops the wait. It does not cancel the work of the probe.
- The upstream fetches keep their own limits: 5 s for each QuantVPS document, 5 s for the rig document, 10 s for the IBKR monitor.
- Error text: a thrown error is replaced by a fixed text for its probe. Only three typed upstream errors add their own text, which is a fixed string with at most an HTTP status or the name of an environment variable.
- Stored collector texts (provider summaries, issue messages, overdue reasons) are not thrown errors. They pass with a length limit. Operators already read them on the Connections page.
- All texts are cut to the bounds of the contract. An empty text becomes "No detail reported by source". A time at or before zero or at or after year 10000 is sent as null.
- A defect in the pure function is not caught. The request fails and the page shows its error panel or keeps the last status with a warning. A made-up degraded answer would hide the defect.
- The browser stops waiting for a request after 20 s. See "Page behavior".
- Evidence: groups "failed probes", "probe deadline" and "nothing wired" of `packages/api/src/system-status-server.test.ts`; groups "times" and "text bounds" of `packages/api/src/system-status.test.ts`.

### Events

Each failed or late probe starts one semantic event named `system_status.probe_failed` when the server context has an event sink. The event holds the probe id, an error class, the duration, the request id, the outcome `failure` and the category `probe-deadline` or `probe-error`. It never holds the error message. The error class field holds the name of the thrown error; the type name for a rejection that is not an error, for example `string`; `Error` for a name that is not an identifier; or `ProbeDeadlineError` for a late probe. The connectivity and price freshness reads keep the class of the storage error that the reused handler replaces.

The response does not wait for the event. The emit goes to the `waitUntil` of the request when the context has one. A sink that fails or never settles does not fail or hold the request. A `waitUntil` that throws does not fail the request either; the emit then runs unattended. The event repeats on each request while a probe fails, with no limit by time. Evidence: tests "emits one semantic event for each failed probe with the error class and no message", "names the class of a storage error that a reused handler replaces", "does not wait for a sink that never settles, with and without waitUntil", "answers when the event sink itself fails" and "answers when the waitUntil of the request throws, and still emits each event" in `packages/api/src/system-status-server.test.ts`.

### Data reduction

| Probe | Enters the evaluator | Reaches the response | Dropped at the probe |
| --- | --- | --- | --- |
| Connectivity health | The health result (provider entries, issues, open alert keys, pending delivery), the count and the newest time of the records of each flow provider and of the OpenBB runs, one flag that the delivery state was read | For each provider: status, summary text, configured flag, record count, newest record time. For each issue: key, source name, message, last failure time, category. The number of open alert keys and the pending delivery state as a fixed text. | The collector rows |
| OpenBB schedules | Monitored count, the overdue source entries | Counts. For each overdue source: id, label, reason or kind and last status, overdue time. | Run rows, table statistics, flow rows |
| Price freshness | The freshness result | Expected session, series counts. For each stale series: table, id, last date, sessions behind, budget. The number of open alert keys and the pending delivery state as a fixed text. | The stored rows |
| QuantVPS status | For each container: name, present, running, status, health, exit code, memory kill flag, restart count, start and finish time, count of log error lines. Snapshot age, time, stale flag, v2 failure flag. | The same container fields as text, metrics and times | Positions, orders, fills, equity, risk, log text, host label, v2 error text |
| Rig engine status | The status document: for each unit the name, timer flag, service state, result, exit status, run times | The unit fields as text and times, except the next run time | Nothing |
| IBKR monitor | Connected flag, gateway state, account mode, mode error, state start time, stale flag | Gateway state, account mode or mode error, freshness, start time | Balances, positions, orders, executions, PnL |
| Record reads | The fields in the "Record types" table | Counts, the newest time, the session day of the drafts | Every other field of every row |
| Settings | The capability projection (four values are read), the ntfy flag, the portfolio flag | On, off, present or absent | Setting values |

Evidence: test "sends no balance, position, order, fill, equity or PnL value" in `packages/api/src/system-status-server.test.ts`. It builds the response from snapshots with such values and searches the whole serialized response.

### Access

- The procedure uses the operator access middleware of `packages/api/src/server/operator-access.ts`. It answers an operator session and an agent viewer session. No session gives 401. A signed-in user who is neither gives 403.
- An API key cannot call the procedure, with read access or with write access. The key scope gate answers 403 before the key is read. A comment in `packages/api/src/server/handler.ts` gives the reason: no script or tool reads the endpoint, and the response holds unit names and the gateway state.
- The sidebar shows "System status" first in the Data & Ops group. `/status` is an operator-only route, so the link is absent for a session that is not an operator. The web session counts agent viewers as operators for route lists (`apps/web/src/lib/request-portal-session.ts`).
- The page has no server-side redirect. A non-operator who opens `/status` gets the operator access panel after the API answers 403, and no service row.
- The robots file disallows `/status`. `/status` is an allowed sign-in callback path.
- Evidence: group "access" of `packages/api/src/system-status-server.test.ts`; test "rejects key requests on every other procedure even when a session is also valid" in `packages/api/src/agent-api-keys.test.ts`; test "matches the reviewed read list" in `packages/api/src/agent-viewer.test.ts`; test "removes operator-only pages for non-operators and keeps them for operators" in `apps/web/src/app/(portal)/layout.test.ts`; test "keeps private, portal, authentication, admin, and API routes out of robots" in `apps/web/src/app-foundation.test.ts`.

### Page behavior

- `apps/web/src/app/(portal)/status/page.tsx` is a server component that renders the header and the client workspace. It reads no data on the server. The route has a loading file and an error file.
- The workspace calls the procedure through the generated oRPC client. That client uses the RPC link, so the browser sends `POST /api/orpc/systemStatus/overview`; the route `GET /system-status/overview` is the OpenAPI form of the same procedure. Its states are loading, ready, forbidden, unauthorized and error.
- Refresh interval: 60 s. A tick starts a request only when the tab is visible and no request is pending. On return to a tab that was hidden, the page asks at once when the last answer is at least one interval old. The user can pause the timer.
- Request deadline: 20 s. After it, the page stops waiting, aborts the request and reports "The status request did not answer within 20 seconds".
- The Refresh button is never disabled. A click replaces the pending request, and the answer of the replaced request is ignored.
- When a refresh fails, the page keeps the last status and shows a warning with the error and the time of that status.
- Stale warning: when the shown status arrived more than two intervals ago (120 s), the page shows a warning that names the time of the shown status and says that newer status is not loaded, also while a request is pending. The age is measured on the browser clock from the arrival of the answer. A timer advances that clock every 5 s, only in the ready and error states. On return to the tab the page reads the clock at once.
- On 401 the timer stops and a "Session ended" panel links to sign-in with a return to `/status`. On 403 the timer stops and the operator access panel shows.
- A failed first load shows an error panel with Retry. Its text says that the database or the web app itself can be down, because this page reads the control-plane database through the web app.
- Numbers: a null total prints "Not read", never 0. Every other total is exact and prints without a plus sign. The page has four summary cards: "Operational services", "Service problems", "Records" and "Records needing review". The two record cards say which types the sums cover ("in M record types", or "in N of M record types" when some types have no count), give the count of types that were not read or not configured, and print "Not read" when no type was read.
- Times: a row prints "Since" and the time, or "Source reports no time for this state". A sub-item without a `since` prints "No state start reported", also when its detail names another time (a container start, a last exit). A record card without a time prints "No record time read".
- Filters: a text query, four state buckets ("All", "Needs attention", "Operational or read", "Not probed or off") and a section view ("All", "Services", "Records"). `not_probed`, `idle` and `unconfigured` are in the last bucket. `unread` counts as needing attention. The text query reads names, ids, reasons, next steps, summaries and sub-item texts; it does not read metrics or state labels. The bucket counters follow the section view and the query. When the filters match nothing, the page shows a "No matching status items" panel with a "Reset filters" button. Fifteen services with up to 120 sub-items each justify a text filter.
- A service row opens its sub-items with a "Details (N)" button. A row without `href` has no link. Links inside the portal use an arrow icon.
- Accessibility: the headline and the overall badge are in a polite live region. Toggle buttons use `aria-pressed` with one stable label. The Details button sets `aria-expanded`, and `aria-controls` only while the list is in the page. Refresh sets `aria-busy`. State is given as badge text, not by color alone. Buttons come from `packages/ui/src/button.tsx`, whose base class sets a minimum size of 44 px.
- The timed refresh follows the pattern of the Deployments page: an interval and a visibility check.
- Evidence: the tests of `apps/web/src/components/portal/system-status-workspace.test.tsx` and `apps/web/src/components/portal/system-status-model.test.ts` named in "Testing".

### Lab entry

The lab has one entry for every portal page. The test "has one entry for every portal page" in `apps/web/src/lab/entries/index.test.ts` fails without it. This entry follows that convention. Its sibling in the same file is the Connections entry. `apps/web/src/lab/entries/data-settings.tsx` adds a "System status" entry for `/status`. It renders the real workspace with a gateway that returns the fixture `LAB_SYSTEM_STATUS` and with the refresh interval 0, so the lab makes no request and shows no timer control and no stale warning. The fixture has seven services and five record types with fictional names. It holds two `not_probed` services, one `unread` record type, one total above 1000 and three null `href` values. Evidence: test "shows a system status that the status rules can produce, with every evidence state" in `apps/web/src/lab/entries/data-settings.test.tsx`.

## Repository rule compliance

- [Golden rule 1, contracts first](../../../../AGENTS.md#golden-rules) and [Contracts, data, and providers](../../../../AGENTS.md#contracts-data-and-providers): the contract, its schemas and its typed errors are a separate file with its own test.
- [Golden rule 2, ports and adapters](../../../../AGENTS.md#golden-rules): the feature imports no vendor SDK. Upstream reads go through the existing fetch functions.
- [Golden rule 4, tests and the 100% gate](../../../../AGENTS.md#golden-rules): no file that this change creates is in `scripts/ci/coverage-baseline.json`, so each new source file must reach 100%. Three modified files are in that list (`apps/web/src/components/portal/agent-ops-client.tsx`, `packages/api/src/server/handler.ts`, `packages/api/src/server/router.ts`); their recorded minimums stay.
- [Golden rules 6 and 7, Drizzle only and oRPC only](../../../../AGENTS.md#golden-rules): the page reads through oRPC, and the handler reads PostgreSQL through existing repositories. There is no new SQL and no migration.
- [Golden rule 10, keep docs live](../../../../AGENTS.md#golden-rules): `CHANGELOG.md` has one entry, and `packages/api/openapi.json` is regenerated.
- [Golden rules 11 and 12, truthful manifest and no speculative infrastructure](../../../../AGENTS.md#golden-rules): a capability that is on is shown as not probed, not as working. The design adds no service, store or dependency.
- [Events, observability, and errors](../../../../AGENTS.md#events-observability-and-errors): a failed probe starts a semantic event and is not dropped. The event holds an error class and no message.
- [Vertex Research specialization](../../../../AGENTS.md): the feature is read-only. It does not log in to the broker, restart a service or act on a problem that it reports.
- [UI constitution](../../../../AGENTS.md#ui-constitution): shared components and theme tokens, 44 px targets, stable labels and reserved counter width, no emoji control.
- ADR-018 in `ARCHITECTURE.md`: the probe isolation uses the helper of `packages/api/src/server/effect-pipeline.ts`. The deadline is a timeout of the Effect library itself.

## Performance and load

The measurements below come from card `vertex-status-exact-record-counts`; the other facts come from the code.

- One request has one database connection (`packages/db/src/server/client.ts`). Its statements run one after another, each with the 10 s driver timeout of that file. Only the upstream fetches run in parallel with each other and with the database work.
- One request makes 19 repository calls: 3 for connectivity, 4 for the OpenBB schedules, 3 for price freshness and 9 for the record reads (the agent summary serves two record types).
- Measured on the end-to-end server (seeded database, `log_statement=all`, five warm requests each; card `vertex-status-exact-record-counts`): 82 statements and a median of 56 ms before that card, 26 statements and a median of 41 ms after it. The 26 include the 2 statements of the session check. The connectivity probe reads the recent flow samples of all 24 pairs in one lateral statement (was 24). The OpenBB schedule probe reads the newest short volume date only (was the row count and newest date of 20 tables) and no flow sample (was 10 statements whose rows the overdue rule never reads). The record reads are one count statement each.
- One request makes up to 4 upstream requests: the rig document, the IBKR monitor, and one or two QuantVPS documents.
- All probes start together and each stops waiting after 12 s. All database statements of the request share one connection, so the 12 s act as one group deadline for the database probes: a statement that waits behind others can pass the deadline without a fault of its own. The response does not wait for a probe event.
- The request holds one of 8 request database slots of its server instance while it runs (`packages/db/src/server/request-slots.ts`). When no slot becomes free in 2 s, the server answers 503 with the code `DATABASE_CAPACITY` before the handler runs (`packages/db/src/server/request-scope.ts`).
- A visible tab sends one timed request each 60 s. A hidden tab sends none. A click on Refresh sends one more. The callers are the operators and the agent viewers. The server has no cache and shares no request between callers.

## Testing

| Test file | Rules it proves, by test title |
| --- | --- |
| `packages/api/src/contracts/system-status.test.ts` | "exposes GET /system-status/overview and declares no storage error"; "names the states of v2: not_probed for a service and unread for a record type"; "accepts an overview with a service without a link and a record type without counts"; "refuses a link that leaves the portal"; "refuses the removed and the malformed fields"; "bounds the lists at 24 services and 16 record types" |
| `packages/api/src/system-status.test.ts` | The pure function, one group for each service family, for the overall rule and for the record types. Examples: "lists the fifteen services with their group and link"; "is degraded when no service is confirmed operational"; "never changes the overall state for failed records, and names them after the headline"; "puts every issue of the connectivity result into one service"; "is idle for a flow feed with no record of its own, while the other flow feed is operational"; "is operational for a newest record of 96 hours and idle for an older one"; "uses the order of the Engines page: failed, running, timer off, in order"; "uses the order of the Portfolio page: mismatch, starting, disconnected, stale, mode"; "counts a failed backtest run as a failure for 24 hours only"; "reports every total exactly, without a row limit note"; "sends no time at or after year 10000 and none at or before zero" |
| `packages/api/src/system-status-server.test.ts` | The handler with typed fake repositories and fake fetch. "reports operational overall and the state of every service"; "reports the exact counts of every record type"; "reports totals above the old row limits exactly, with failures of the window"; "reports unconfigured for every unwired service and null counts for every record type"; "reports a feed whose newest record is older than 96 hours as idle"; "isolates every failed probe and sends no thrown error text"; "reports a probe that does not settle as failed after 12 s and clears its timer"; "is stale when the last IBKR data is old, also with a current bridge clock"; "reads the next NYSE trading day on a Saturday"; the event tests named in "Events"; "sends no balance, position, order, fill, equity or PnL value"; the tests of the group "access" |
| `packages/api/src/agent-api-keys.test.ts`, `packages/api/src/agent-viewer.test.ts` | The procedure is in no API key list and is in the reviewed read list of the agent viewer |
| `apps/web/src/components/portal/system-status-model.test.ts` | "names every state as the evidence allows"; "puts a service without a check with the idle and unconfigured ones"; "counts a record type that was not read as needing attention"; "never prints a number for a total that was not read"; "says how many record types the sums cover and why a type is missing"; "calls the status stale after two refresh intervals and never without an interval" |
| `apps/web/src/components/portal/system-status-workspace.test.tsx` | "keeps Refresh enabled with one label and a click replaces the pending request: the older answer arrives last and the newer data stays"; "stops waiting for a first request after 20 seconds and says what may be down"; "warns that the status is old while a refresh is pending, on a clock that a timer advances"; "runs the clock timer only while a state that prints a time is shown"; "filters by state bucket, section and query, and the counters follow the section and the query"; "stops the timer and shows the sign-in step when the session ended"; "skips ticks in a hidden tab and asks at once on return when the last answer is one interval old"; "aborts the pending request on unmount and ignores its answer" |
| `apps/web/src/app/(portal)/status/route-files.test.tsx` | The page, loading and error files render |
| `apps/web/src/lab/entries/data-settings.test.tsx` | The lab entry renders, and the fixture parses with the output schema, tallies with its own counts, has no breakdown line with the count zero, and prints an exact total and the time metrics |
| `apps/web/src/app-foundation.test.ts`, `apps/web/src/app/(portal)/layout.test.ts` | `/status` is in the navigation, the route lists and the robots rule, and is absent for a member who is not an operator |
| `tests/e2e/system-status.spec.ts` | "an operator reads the overall outage, the rig engines outage, the store row and a row that is not configured": the test server has one upstream setting, and its capture server answers 404 for the rig status file, so `rig-engines` and the overall state are `outage`, `postgres-storage` is `operational` and `alert-delivery` is `unconfigured`. "a member who is not an operator sees the operator access panel and no service row" |
| `tests/e2e/auth.spec.ts`, `tests/e2e/account-admin-theme.spec.ts`, `tests/e2e/fixtures.ts` | `/status` is in the operator-only sidebar list and in the list of sidebar pages with one h1. The fixtures file holds the sign-up message that two specs now share |

The status-language tests (`packages/api/src/status-language.test.ts`, `apps/web/src/status-language.test.ts`) scan the new texts and refuse a vague status word. The end-to-end specs run with `bun run test:e2e`.

## Risks

| Area | Risk | Mitigation | Residual risk |
| --- | --- | --- | --- |
| Failure | A probe or the request hangs, and old green data stays on the page. | 12 s probe deadline, 20 s browser deadline, Refresh stays enabled, stale warning after two intervals. | The warning appears up to 5 s after its limit. |
| Failure | The page shares the web app and the database with what it reports. When they are down, the page cannot load. | The first-load error text names this cause. A full slot pool answers 503 and the page shows a failed load or a failed refresh. | An operator needs another way to see that the web app is down. This page is not it. |
| Failure | One failed status fetch gives `outage`, and the state can change from one refresh to the next. | The reason text says that the endpoint did not answer. The detail pages show the same failure from the same fetch. | The page has no history, so it cannot count failures in a row. Kept by decision. |
| Failure | A session check that fails for a storage reason, or a defect in the pure function, fails the whole request. | The page shows the error panel, or keeps the last status with a warning. | No status is shown on a first load. |
| Failure | The 12 s deadline is a group deadline for the database probes. One slow statement delays the probes behind it, so several can pass the deadline together. | Each late probe is reported as not read, never as zero. | Several record types read "Not read" for one slow statement. |
| Failure | A probe event is lost, or events pile up while a probe keeps failing. | The response never waits for the sink. With a `waitUntil` in the context the emit outlives the response. | Without `waitUntil` the runtime can cut the emit. One event for each failed probe, each request and each open tab, with no limit by time. |
| Failure | The state rules could drift from the rules on three detail pages. | One shared function per rule in `packages/api/src/service-health.ts`, with tests of the order (follow-up card `vertex-status-shared-health-rules`, done 2026-11-29). | None known. |
| Failure | A record feed is `idle` after 96 hours without a record. | The limit covers a three-day weekend: 89.5 hours from the Friday close to the Tuesday open. | A longer market closure shows a working feed as idle. |
| Security and privacy | Error text with SQL, parameters or internal URLs reaches a client. | Fixed probe texts. The test "isolates every failed probe and sends no thrown error text" searches the response for the thrown texts. | Stored collector texts pass with a length limit, as on the Connections page. |
| Security and privacy | Account data reaches the response. | Reduction at the probe (see "Data reduction") and the test "sends no balance, position, order, fill, equity or PnL value". | None known. |
| Security and privacy | Internal names (container names, unit names, environment variable names, alert source names) are in the response. | Only operator and agent viewer sessions can read it. No API key. No host label. Robots rule. | An agent viewer reads the same names as an operator. |
| Load | 26 statements (measured on the end-to-end server) and up to 4 upstream requests for each request, which holds 1 of 8 database slots while it runs. | 60 s interval, no request from a hidden tab, no second timed request while one is pending. The probe deadline bounds the wait of the handler. | Load grows with the number of open tabs and with clicks on Refresh. The deadline does not cancel a statement that is running. The deploy card measures one live request. |
| Load | A count statement reads every row of its table, where a list read stopped at 100 rows. | The tables are small control records; the measured request is faster than before. A count of an indexed status column needs no sort. | A very large table makes one count slower; the 12 s probe deadline still bounds the wait. |

Rollback: revert the commits of this change and deploy the web app with the normal procedure. There is no migration and no stored state.

## Out of scope

- Any write or action: orders, arming, restarts, retries, approvals.
- A new data store, table, migration, queue or cache.
- Account balances, positions, PnL or secrets in the response.
- Status history, uptime numbers, incident notes, alerts from this page, and a public status page.
- A live check of ntfy, of the portfolio snapshot endpoint and of the capabilities. They show as not probed.
- A server cache or a shared in-flight request (alternative 6). Exact record totals and narrower reads were done in follow-up card `vertex-status-exact-record-counts`.
- One shared rule function for this page and the detail pages, and a neutral name for the failure helper that this page borrows from the portfolio monitor: follow-up card `vertex-status-shared-health-rules` (done 2026-11-29: `packages/api/src/service-health.ts` and `describeApiFailure` in `apps/web/src/components/portal/api-failure.ts`).
- The deployment of the web app with this change and the measurement of one live request: card `vertex-gauntlet-status-page-deploy`. The three cards named in this list are cards of the job tracker.
- Changes to the Connections, Deployments, Engines or Portfolio pages.

## Acceptance criteria

Criteria 1 to 11 are proved in `packages/api/src/system-status-server.test.ts` or `packages/api/src/system-status.test.ts`. Criteria 12 to 17 are proved in `apps/web/src/components/portal/system-status-workspace.test.tsx`.

1. No session gives 401 and a member gives 403: "refuses a request without a session with 401 and a member with 403".
2. An operator session gets 200 with 15 services and 10 record types, and an agent viewer session gets 200: "answers an operator session and a read-only agent viewer session".
3. An API key gets 403: "refuses an API key of an operator, with read access and with write access".
4. With everything wired and healthy, the overall state is `operational` and every service has its expected state: "reports operational overall and the state of every service".
5. Nothing reads as healthy without evidence: "is degraded when no service is confirmed operational"; "is not configured when the repository of the feed is not wired, never operational"; "reports a feed whose repository answered with no record as idle, never operational"; "reports a flow feed with no record of its own as idle while the other flow feed is operational"; "reports a feed whose newest record is older than 96 hours as idle".
6. A failed probe changes only its own row, and no thrown text is in the response: "isolates every failed probe and sends no thrown error text".
7. A probe that never settles is reported as failed after 12 s, and the request answers: "reports a probe that does not settle as failed after 12 s and clears its timer".
8. Each failed probe starts one event without the message, and the response does not wait for it: "emits one semantic event for each failed probe with the error class and no message"; "does not wait for a sink that never settles, with and without waitUntil".
9. The serialized response holds no balance, position, order, fill, equity or PnL value: "sends no balance, position, order, fill, equity or PnL value".
10. A failed query gives `unread` with null counts, and every other total is exact: "is unread with null counts for a failed query, and unconfigured for an unwired repository"; "reports every total exactly, without a row limit note".
11. Failed records never change the overall state: "never changes the overall state for failed records, and names them after the headline".
12. The browser stops waiting after 20 s: "stops waiting for a first request after 20 seconds and says what may be down".
13. The stale warning shows while a request is pending: "warns that the status is old while a refresh is pending, on a clock that a timer advances".
14. Refresh stays enabled and the newer answer wins: "keeps Refresh enabled with one label and a click replaces the pending request: the older answer arrives last and the newer data stays".
15. An ended session stops the timer and shows the sign-in step, and a 403 stops the timer and shows the operator access panel: "stops the timer and shows the sign-in step when the session ended"; "stops the timer and shows the operator access panel on 403".
16. A null count prints "Not read", and every other count prints exactly: "prints Not read for a count that no query returned and every other count exactly".
17. A row without a detail page has no link: "prints every service state with its own label and a link only for a row with a page".
18. The contract refuses an outside link and bounds the lists: "refuses a link that leaves the portal" and "bounds the lists at 24 services and 16 record types" in `packages/api/src/contracts/system-status.test.ts`.
19. A non-operator has no sidebar link: "removes operator-only pages for non-operators and keeps them for operators" in `apps/web/src/app/(portal)/layout.test.ts`.
20. In a browser, an operator reads the overall outage of the test server with the exact state of three rows, and a member sees the access panel: both tests of `tests/e2e/system-status.spec.ts`, run with `bun run test:e2e`.
21. The generated OpenAPI file matches the contracts, and this document passes the document checks: `bun run openapi:check`, `bun run lint:markdown` and `bun run docs:check`.
22. Each new source file has 100% line, branch, function and statement coverage: the two coverage commands in "Phases".

## Detailed Implementation Plan

This section is a record of what was built. It names helpers and constants. The normative change is the difference between the base branch at commit `58561776` and the head of the pull request branch. The file table lists every file of that difference and the three documents of this folder. The rework after review round 1 is commits `c0b79bf0` (API) and `a109e336` (web). The rework after review round 2 follows them on the same branch.

### File boundary

| Path | Status | Role |
| --- | --- | --- |
| `packages/api/src/contracts/system-status.ts` | Created | Schemas, state lists, errors, route |
| `packages/api/src/contracts/system-status.test.ts` | Created | Contract tests |
| `packages/api/src/contract.ts` | Modified | Registers `systemStatus` |
| `packages/api/src/system-status.ts` | Created | Probe result types and the pure function `evaluateSystemStatus` |
| `packages/api/src/system-status.test.ts` | Created | Tests of the pure function |
| `packages/api/src/server/system-status.ts` | Created | Probes, deadline, error text rule, event, handler, router |
| `packages/api/src/system-status-server.test.ts` | Created | Handler, deadline, event, privacy and access tests |
| `packages/api/src/server/router.ts` | Modified | Mounts `systemStatusRouter` |
| `packages/api/src/server/connectivity.ts` | Modified | Exports `runtimeConfigOf` for reuse |
| `packages/api/src/connectivity-health.ts` | Modified | Exports `flowProviderMeta`, which gives the provider of a flow source |
| `packages/api/src/server/handler.ts` | Modified | Comment why the procedure is no key path; the refusal message is built from the two key lists |
| `packages/api/src/agent-api-keys.test.ts` | Modified | The procedure is in no key list; the full refusal message |
| `packages/api/src/agent-viewer.test.ts` | Modified | The procedure is in the reviewed read list |
| `packages/api/src/index.ts` | Modified | Exports the output type and the output schema only |
| `packages/api/openapi.json` | Modified | Generated with `bun run openapi:generate`; never edited by hand |
| `apps/web/src/components/portal/system-status-model.ts` | Created | Labels, buckets, filters, grouping, card texts, stale rule |
| `apps/web/src/components/portal/system-status-model.test.ts` | Created | View-model tests |
| `apps/web/src/components/portal/system-status-workspace.tsx` | Created | Client workspace and loader |
| `apps/web/src/components/portal/system-status-workspace.test.tsx` | Created | Workspace tests |
| `apps/web/src/components/portal/agent-ops-client.tsx` | Modified | Text `system-status` for the operator access panel |
| `apps/web/src/app/(portal)/status/page.tsx` | Created | Route page |
| `apps/web/src/app/(portal)/status/loading.tsx` | Created | Route loading state |
| `apps/web/src/app/(portal)/status/error.tsx` | Created | Route error state |
| `apps/web/src/app/(portal)/status/route-files.test.tsx` | Created | Route file tests |
| `apps/web/src/lib/navigation.ts` | Modified | Sidebar item; `/status` in the portal route list and in `OPERATOR_PORTAL_ROUTE_PATHS` |
| `apps/web/src/lib/server-session.ts` | Modified | `/status` in the allowed sign-in callback roots |
| `apps/web/src/app/robots.ts` | Modified | Disallows `/status` |
| `apps/web/src/app-foundation.test.ts` | Modified | Navigation and robots lists |
| `apps/web/src/app/(portal)/layout.test.ts` | Modified | Route lists for operators and members |
| `apps/web/src/lab/entries/data-settings.tsx` | Modified | Lab entry |
| `apps/web/src/lab/fixtures/data-settings.ts` | Modified | Fixture `LAB_SYSTEM_STATUS` |
| `apps/web/src/lab/entries/data-settings.test.tsx` | Modified | Lab entry and fixture tests |
| `tests/e2e/system-status.spec.ts` | Created | Browser tests of the page |
| `tests/e2e/auth.spec.ts` | Modified | `/status` in the operator-only sidebar list; imports the shared sign-up message |
| `tests/e2e/fixtures.ts` | Modified | Exports `SAFE_ACCOUNT_EMAIL_MESSAGE` for the two specs that use it |
| `tests/e2e/account-admin-theme.spec.ts` | Modified | `/status` in the sidebar page list |
| `docs/vertex-rebuild/system-status-before-after.svg` | Created | The picture at the top of this document |
| `plan.md`, `goldfish_review_report.md`, `2026-11-29_DRIFT_REPORT.md` in the folder of this document | Created | This document, the review report and the drift check |
| `CHANGELOG.md` | Modified | One entry under Unreleased |

`packages/api/src/server/operator-access.ts` has no net change: an earlier commit of the branch added the procedure to `AGENT_API_KEY_READ_PROCEDURES`, and the rework removed it.

### Phases

The commits of the branch do not follow these phases one to one. The phases give an order in which the change builds and tests after each step. A phase runs the command of its package with only the test files of that phase, then `pnpm exec biome check` on its changed files. Before merge: `bun run check` and `bun run test:unit`.

1. Contract: `packages/api/src/contracts/system-status.ts` and its test. The contract is not registered yet, so the router still type-checks.
2. Pure function: `packages/api/src/system-status.ts` and its test.
3. Server and access: `packages/api/src/server/system-status.ts`, the registration in `packages/api/src/contract.ts`, the mount in `packages/api/src/server/router.ts`, the two exports of the package index, the exports of `runtimeConfigOf` and `flowProviderMeta`, the handler comment and message, and the three API test files. Then `bun run openapi:generate`, `bun run openapi:check` and `pnpm --filter @darkfactory/api exec tsc --noEmit`.
4. View-model: `apps/web/src/components/portal/system-status-model.ts` and its test.
5. Page and access lists: the workspace, the operator access text, the three route files, the navigation, session and robots files, the lab entry and fixture, their tests, and the `/status` entry in the two existing end-to-end lists. Check with the web command and, in `apps/web`, `pnpm exec tsc --noEmit -p tsconfig.json`.
6. Browser test and documents: the shared message in `tests/e2e/fixtures.ts`, `tests/e2e/system-status.spec.ts`, the picture, the three documents of this folder and `CHANGELOG.md`. Check with `pnpm exec tsc --noEmit -p tests/tsconfig.json`, `bun run test:e2e`, `bun run lint:markdown` and `bun run docs:check`.

API command, run in `packages/api`, and web command, run in the repository root:

```sh
# in packages/api
pnpm exec vitest run --config ../../vitest.config.ts --project unit src/contracts/system-status.test.ts src/system-status.test.ts src/system-status-server.test.ts src/status-language.test.ts src/agent-api-keys.test.ts src/agent-viewer.test.ts --coverage --coverage.include=src/system-status.ts --coverage.include=src/server/system-status.ts --coverage.include=src/contracts/system-status.ts
# in the repository root
pnpm exec vitest run --project unit apps/web/src/components/portal/system-status-model.test.ts apps/web/src/components/portal/system-status-workspace.test.tsx 'apps/web/src/app/(portal)/status/route-files.test.tsx' apps/web/src/lab/entries/data-settings.test.tsx apps/web/src/status-language.test.ts --coverage --coverage.include=apps/web/src/components/portal/system-status-model.ts --coverage.include=apps/web/src/components/portal/system-status-workspace.tsx --coverage.include='apps/web/src/app/*/status/*.tsx'
```

### Test seams

- `packages/api/src/server/system-status.ts#handleSystemStatusOverview`: the handler as a function of a context and options, without HTTP.
- `packages/api/src/server/system-status.ts#SystemStatusServerOptions` with `clock`, `probeDeadlineMs` and the fetch options `deployStatus`, `enginesStatus` and `ibkrMonitor`. `packages/api/src/server/system-status.ts#setSystemStatusOptionsForTesting` sets these options for the router in HTTP tests.
- `packages/api/src/system-status.ts#evaluateSystemStatus`: takes probe results as plain values, so each rule has a test without a server.
- `apps/web/src/components/portal/system-status-workspace.tsx#SystemStatusWorkspace`: the props `gateway`, `now` and `refreshMs`. `refreshMs` 0 switches the timer and the stale warning off.

### Helpers and reused read functions

- `runProbe` runs one probe. The isolation is `isolateStepEffect` of `packages/api/src/server/effect-pipeline.ts`. The deadline is `Effect.timeoutOrElse` of the Effect library; the timeout helper of that file is not used. `sanitizeProbeError` applies the error text rule. `reportProbeFailure` starts the event and does not await it. `recordingFailure` and `storageFailure` keep the error class of a read inside a reused handler. `recordFeedVerdict` holds the feed rule. `clampText` bounds a text. `withSubItemFloor` raises a service for a sub-item problem.
- Reused reads, none of which writes: `handleConnectivityHealth`, `loadOpenbbSourceEvaluation`, `handlePriceFreshness`, `fetchDeploymentSnapshot`, `fetchEnginesStatus`, `fetchIbkrMonitorSnapshot`, `orderSessionDay`, `runtimeConfigOf`, `flowProviderMeta`, and the repository calls of the "Record types" table.
- Shared page rules (2026-11-29): `containerHealth`, `engineUnitHealth` and `ibkrGatewayHealth` in `packages/api/src/service-health.ts`, called by `isProblem` in `apps/web/src/components/portal/deployments-workspace.tsx`, `engineHealth` in `apps/web/src/components/portal/engines-workspace.tsx` and `monitorHealth` in `apps/web/src/components/portal/portfolio-monitor-model.ts`. The IBKR stale limit is `ibkrStaleAfterSeconds` of the contract constants `IBKR_DATA_STALE_REFRESH_INTERVALS` and `IBKR_DATA_STALE_MIN_SECONDS`.
- The page classifies a failed request with `describeApiFailure` from `apps/web/src/components/portal/api-failure.ts` (named `describePortfolioMonitorFailure` in `portfolio-monitor-client.ts` until 2026-11-29).

### Constants

| Constant | Value | File |
| --- | --- | --- |
| `DEFAULT_PROBE_DEADLINE_MS` | 12 000 ms | `packages/api/src/server/system-status.ts` |
| `IBKR_STALE_AFTER_SECONDS` | 180 s: `ibkrStaleAfterSeconds(SYSTEM_STATUS_REFRESH_SECONDS)` | `packages/api/src/server/system-status.ts` |
| `IBKR_DATA_STALE_REFRESH_INTERVALS` | 3 intervals | `packages/api/src/contracts/portfolio-monitor.ts` |
| `IBKR_DATA_STALE_MIN_SECONDS` | 30 s | `packages/api/src/contracts/portfolio-monitor.ts` |
| `SYSTEM_STATUS_REFRESH_SECONDS` | 60 s | `packages/api/src/contracts/system-status.ts` |
| `DEPLOY_STALE_AFTER_SECONDS` | 120 s | `packages/api/src/contracts/agent-ops.ts` |
| `ENGINE_STATUS_STALE_SECONDS` | 180 s | `packages/api/src/contracts/engines.ts` |
| `SYSTEM_STATUS_RECORD_WINDOW_MS` | 24 hours | `packages/api/src/system-status.ts` |
| `FEED_RECORD_MAX_AGE_HOURS` | 96 hours | `packages/api/src/system-status.ts` |
| `SUB_ITEM_LIMIT` | 120 sub-items | `packages/api/src/system-status.ts` |
| `SYSTEM_STATUS_REFRESH_MS` | `SYSTEM_STATUS_REFRESH_SECONDS` × 1000 (60 000 ms) | `apps/web/src/components/portal/system-status-workspace.tsx` |
| `REQUEST_DEADLINE_MS` | 20 000 ms | `apps/web/src/components/portal/system-status-workspace.tsx` |
| `CLOCK_TICK_MS` | 5000 ms | `apps/web/src/components/portal/system-status-workspace.tsx` |
| `STALE_AFTER_INTERVALS` | 2 intervals | `apps/web/src/components/portal/system-status-model.ts` |

Text bounds in the pure function, each below its contract bound: 380 characters for a reason, 280 for a sub-item detail, 300 for a record summary and 290 for the headline.
