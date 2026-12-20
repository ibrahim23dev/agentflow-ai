# Reliable asynchronous workflows

This extends the [six-agent runtime](agent-runtime.md). PostgreSQL owns workflow and delivery state; Redis/BullMQ schedules references. The modular monolith and separate worker remain. No live model, real email provider, automatic sales cadence or external follow-up policy is introduced.

## Queue architecture

```mermaid
flowchart LR
  API[Authenticated NestJS API] --> TX[Transaction: state + audit + outbox]
  TX --> PG[(PostgreSQL / forced tenant RLS)]
  PG --> Dispatch[Bounded dispatcher / every second]
  Dispatch --> In[inbound-requests]
  Dispatch --> Agents[agent-execution]
  Dispatch --> Quotes[quotation-processing]
  Dispatch --> Notify[notifications]
  Dispatch --> Follow[follow-ups]
  In --> Runtime[Shared fenced application services]
  Agents --> Runtime
  Quotes --> Runtime
  Runtime --> PG
  Notify --> Gate[Approved immutable draft / explicit sandbox request]
  Gate --> Capture[Local Mailpit only / fixed sink recipient]
  Follow --> Reminder[Internal reminder audit only]
  Reminder --> PG
  PG --> SSE[Authenticated progress SSE / one-second snapshots]
  PG --> Inspect[Tenant-scoped jobs / controlled recovery]
```

| Queue                | Work                                                              | Concurrency variable (default) |
| -------------------- | ----------------------------------------------------------------- | ------------------------------ |
| inbound-requests     | ORCHESTRATOR stage of persisted intake                            | INBOUND_CONCURRENCY (2)        |
| agent-execution      | SALES, CRM, VERIFICATION, COMMUNICATION stages                    | AGENT_CONCURRENCY (5)          |
| quotation-processing | QUOTATION stage; trusted Decimal calculation/draft tools          | QUOTATION_CONCURRENCY (2)      |
| notifications        | Explicit local sandbox capture of a completed approved draft      | NOTIFICATIONS_CONCURRENCY (2)  |
| follow-ups           | Explicitly scheduled internal reminder, recorded once in AuditLog | FOLLOW_UPS_CONCURRENCY (2)     |

The foundation queue retains its probe behavior and WORKER_CONCURRENCY. The earlier `automation` queue is retired; stop old workers before starting this worker version. Existing pending run outbox events are discovered and routed automatically; do not purge Redis or reset the database. Queue routing is server-derived from persisted event type and run stage. Job data is strictly `{eventId}`; it never carries credentials, customer content, tenant authority or arbitrary tool arguments.

All five queue consumers live in the separate worker process, with independent concurrency. Further process-level isolation can reuse the shared delivery service; selective queue deployment is not implemented here. PostgreSQL pool capacity must be sized for deployment concurrency.

## Durable delivery and recovery

Additive migrations `202612210005_async_delivery` `202612210006_delivery_reconciliation` and `202612210007_delivery_priority` extend the existing OutboxEvent without adding/replacing business models. Fields record status, owner, lease, attempts, manual retries, safe error, send-start marker and sandbox receipt. Existing organization relationships/RLS cover these fields. Minimal service-only SECURITY DEFINER functions discover routing IDs; owner-checked lookup policies and active user/member checks remain. Runtime callers cannot choose tenant identities by posting an ID.

```mermaid
stateDiagram-v2
  [*] --> PENDING: committed outbox
  PENDING --> RUNNING: CAS claim / owner / bounded lease / attempts++
  RUNNING --> SUCCEEDED: state/effects acknowledged
  RUNNING --> PENDING: retryable dependency failure / due time
  RUNNING --> DEAD: exhausted budget or terminal validation
  RUNNING --> SENDING: sandbox send marker committed first
  SENDING --> SUCCEEDED: Mailpit receipt recorded
  SENDING --> DEAD: uncertain response or expired sender
  PENDING --> CANCELLED: authorized cancellation
  RUNNING --> CANCELLED: fence/cancellation wins
  DEAD --> PENDING: reviewed safe transport retry only
```

Discovery checks persisted due dates and leases rather than publishedAt. A bounded poll takes at most 50 candidates and prioritizes live work over historical acknowledgment reconciliation. A published timestamp cannot lose work when a Redis enqueue/acknowledgment is interrupted. Retryable dependency failures use persisted exponential delays with 50% jitter. BullMQ also uses exponential backoff/jitter; durable attempts cap processing across re-enqueues/restarts, so resetting a Redis job does not reset the database budget. Defaults are JOB_MAX_ATTEMPTS=3, JOB_BACKOFF_MS=1000 and JOB_TIMEOUT_MS=15000. Provider retry budgets remain separate and bounded by run tokens/duration; a terminal provider failure does not automatically restart inference through queue retries.

Queue job IDs include event ID, durable delivery attempt and manual retry generation. This allows a recovered expired database lease to schedule a new attempt even when an old worker's Redis lock has not expired. Database owner checks and workflow fences still decide who can commit. Concurrent dispatcher replicas can encounter harmless duplicate/remove races; the next bounded poll retries from PostgreSQL.

The reconciler also discovers retired workflow versions. If a worker dies after committing a stage but before acknowledging delivery, it marks the old event succeeded (or records the corresponding failed/needs-input outcome) without executing the stage again. Valid workflow errors and exhausted processing attempts become durable **DEAD records in PostgreSQL**, the dead-letter store. There is no extra Redis DLQ consumer. Malformed Redis envelopes are unrecoverable and retained in BullMQ's failed set; they have no authorized tenant record. Do not expose raw Redis exception stacks in the public API.

Idempotent per-run lead/quote/draft keys, successful tool-result reuse, transactional audits, CAS workflow versions, active-time deadlines and fencing protect business effects. No database transaction spans provider/network calls. Shutdown stops publication, aborts inference, waits for the active dispatcher and closes workers/queues/connections; the main process retains its 15-second shutdown ceiling. A SIGKILL cannot run cleanup: expired persisted leases and attempt-specific jobs handle recovery. Expired inference conservatively charges lost active time and fails closed; it does not assume an unknown model call was free or safe to replay.

JOB_TIMEOUT_MS bounds sandbox network calls and its delivery lease; internal DB transactions retain the existing 10-second transaction ceiling. AI_MAX_DURATION_MS bounds cumulative active inference time; the execution delivery lease uses that run's pinned limit plus a 10-second margin. Queue and approval waiting do not consume active inference time. No promise of exactly-once inference or exact provider billing is made.

## API, progress and controlled operations

All paths below are relative to `/api/v1/organizations/:org/automation`. Existing authentication, CSRF, CORS and rate limits apply. Current tenant membership is authoritative; organization URL parameters are selectors.

| Route                          | Authorization / behavior                                                                                                                                           |
| ------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| GET `/runs/:id/jobs`           | Any current member; up to 200 oldest delivery records, safe status/errors, attempts, leases, timestamps and sandbox receipt; no raw payload or provider exceptions |
| GET `/jobs/:id`                | Any current member; inspect one tenant-scoped delivery even beyond the bounded run list                                                                            |
| GET `/runs/:id/progress`       | SSE `progress` events with current run + delivery snapshots, at most once/second for 30 ticks; reconnect for further progress                                      |
| POST `/jobs/:id/retry`         | OWNER/ADMIN/MANAGER; strict `{version:<current workflow version>,reason:<3..300 characters>}`; reviewed safe retry                                                 |
| POST `/jobs/:id/cancel`        | OWNER/ADMIN/MANAGER; cancel pending/running work before a sandbox send starts; execution-job cancellation also cancels/fences the run                              |
| POST `/runs/:id/sandbox-email` | OWNER/ADMIN/MANAGER; `{}`, Idempotency-Key, sandbox enabled, completed approved draft required; 202 `{data:{id}}`                                                  |
| POST `/runs/:id/follow-ups`    | OWNER/ADMIN/MANAGER; `{at:"<UTC ISO time>"}`, Idempotency-Key; explicitly schedule internal reminder for WAITING_APPROVAL/COMPLETED run                            |

SSE snapshots come from PostgreSQL rather than a lossy Redis pub/sub channel. Every tick reauthenticates the session/token and rechecks membership. Disconnect cancels the RxJS subscription. Reconnection gives the latest authoritative snapshot; events are not a replay log and there is no Last-Event-ID replay guarantee. This is real-time status streaming, with one-second polling latency, not a UI implementation. Browser EventSource may use existing HttpOnly cookies with `withCredentials:true` and configured trusted CORS. Set ingress buffering/timeouts appropriately. No token is accepted in query strings.

For retry, inspect both the run and jobs first. Stale workflow versions and unauthorized/unsafe requests fail. An execution run may restart its failed stage only for designated transient provider connection/request/timeout codes, with remaining pinned duration/tokens and **no completed tool in that stage**. It gets a new workflow version/event and preserves old attempts, usage and dead letter. Successful earlier stages are not rerun. Semantic invalid output, missing business input, approval rejection, completed/cancelled runs, spent budgets and stages with completed tools require human investigation/new corrected intake rather than blind regeneration. Transport-only DEAD deliveries for still-QUEUED runs can be reset. Manual retries are bounded to three on the same delivery; inference retains cumulative run budgets. Unknown or started email deliveries cannot be retried. Reason, actor and recovery links are audited.

Cancelling a run invalidates pending approvals, increments its fence and cancels unstarted deliveries. Active queue entries may remain until consumed but become no-ops. Once SENDING is committed, cancellation cannot recall a request already in flight. Terminal job data and audit history are retained; automatic retention/pruning jobs remain future work. The existing 200-record inspection bound is not a pagination interface; use GET `/jobs/:id` for individual events beyond this bound, or authorized operational database reporting for longer histories.

Follow-ups do not send customer messages. They create one `followup.ready` audit notification when due. There is no invented reminder frequency: an operator explicitly chooses a time. Scheduling is bounded to the next 30 days as an operational limit; rejected/cancelled/failed workflows suppress pending reminder execution.

## Sandbox-only email

```sh
docker compose --profile sandbox up -d mailpit
# In ignored .env, opt in for BOTH API and worker, then restart them:
# SANDBOX_EMAIL_ENABLED=true
# MAILPIT_URL=http://127.0.0.1:18025
```

Mailpit UI/API: <http://127.0.0.1:18025>. Compose pins an immutable official image digest, persists captures and exposes only its HTTP UI on loopback. SMTP is not exposed to the host. No SMTP relay/release configuration is supplied. The sender uses Mailpit's HTTP capture API, follows no redirects, and accepts only fixed local Mailpit URL choices. It always rewrites To to `sandbox@agentflow.example`; the model/frontend cannot select a network endpoint, mail recipient or body. The canonical draft must still match the actual human-approved quotation; its hash is pinned when queued and checked again before capture. Sandbox capture does not set the customer draft's `sent:false` to true because no customer delivery occurred.

Default `SANDBOX_EMAIL_ENABLED=false` blocks notification requests and execution. No production SMTP/SES/SendGrid or real delivery mode exists. Enabling sandbox never enables delivery to real customers. Captured content can contain tenant data: keep Mailpit private and use fictional fixtures for demonstrations.

Before the HTTP POST, the worker commits SENDING/sendStartedAt. A received receipt becomes SUCCEEDED. Any failure/timeout/crash after that marker becomes DELIVERY_UNKNOWN and is never resent automatically or through the retry endpoint, even if the request may not have reached Mailpit. Inspect the persisted delivery ID header and sandbox messages manually. This at-most-one send attempt trades automatic delivery recovery for duplicate prevention because Mailpit does not provide a transactional idempotency guarantee with PostgreSQL. Real delivery requires an explicitly approved idempotent provider/reconciliation design; it is outside scope.

Official references checked for the retained BullMQ version: [retries and jitter](https://docs.bullmq.io/guide/retrying-failing-jobs), [production connection behavior](https://docs.bullmq.io/guide/going-to-production). Mailpit: [official Docker images](https://mailpit.axllent.org/docs/install/docker/), [HTTP capture API](https://mailpit.axllent.org/docs/api-v1/). No new npm dependency was introduced.

See [failure demonstration](failure-recovery-demo.md) and [executed verification](async-verification.md).
