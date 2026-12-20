# Failure recovery demonstration

Use fictional development/test data only. Keep real email disabled. The automated demonstration uses the existing isolated `agentflow_auth_test_*` database and unique namespace, retains its fixtures/captures and never resets a database. Do not stop a shared Redis service to demonstrate an outage.

## Run the automated demonstration

Follow README setup, provision the explicitly isolated test URLs in ignored `.env.auth-test` as for the authentication suite, then:

```sh
pnpm install --frozen-lockfile
pnpm infra:up
docker compose --profile sandbox up -d mailpit
pnpm test:async
```

The script applies reviewed forward migrations only to the isolated database. It starts an API on 13031, worker probes on 13032 and a fault proxy on 16480. These ports must be free. Default Redis/PostgreSQL/Mailpit ports are 16379/15432/18025. The proxy affects only this test worker's connection; the existing Redis container and data remain untouched. All child processes and proxy sockets close in finally cleanup. Mailpit and database fixtures persist for inspection.

| Scenario                     | Injection                                                                            | Expected evidence and recovery                                                                                                              |
| ---------------------------- | ------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------- |
| OpenAI timeout               | Deterministic provider raises EXECUTION_TIMEOUT                                      | Run FAILED, delivery DEAD, unknown usage retained; manager-controlled retry succeeds only with no completed stage tool and remaining budget |
| Rate limiting                | Provider raises one transient 429-equivalent error with Retry-After                  | Bounded retry completes; uncertain first-call reservation remains visible                                                                   |
| Redis interruption           | Test proxy destroys/rejects worker TCP connections while API still writes PostgreSQL | Worker readiness 503, run stays durably QUEUED; reconnect publishes outbox and completes without duplicate lead                             |
| Duplicate delivery           | Concurrent delivery calls plus a second actual BullMQ envelope                       | One lead/quote/draft; stale/terminal events become no-ops                                                                                   |
| Invalid model output         | Provider emits schema-invalid object                                                 | Strict validation, DEAD safe error, controlled retry refuses semantic regeneration                                                          |
| Worker restart               | SIGKILL while CRM provider is active, then actual worker restart                     | Test advances lease timestamps to simulate elapsed deadline; expired work fails closed with no speculative lead/quotation creation          |
| Approval rejection           | Existing authorized human decision endpoint/service                                  | REJECTED, no draft/notification scheduling                                                                                                  |
| Lost delivery acknowledgment | Mailpit captures the approved sandbox draft, then transport wrapper drops response   | One real local capture; DELIVERY_UNKNOWN, no automatic or manual resend                                                                     |
| Lost workflow acknowledgment | Workflow transition commits before delivery acknowledgment                           | Reconciler marks retired event successful without invoking the agent again                                                                  |

Fault provider and TCP proxy exist only in `scripts/testing/fault-worker.mjs` and the integration harness. Production startup never reads TEST_FAULT or imports that provider. Network/timeout/429 model faults are deterministic simulations, not actual OpenAI calls. Worker termination, Redis connection loss, database transactions and Mailpit captures are real local operations. Lease expiry uses explicitly advanced test timestamps rather than waiting the full two-minute deadline.

## Inspect and recover through the API

Use the normal login/CSRF flow in README, then the [six-agent request example](agent-runtime.md#api-and-local-use). Inspect an authenticated run:

```text
GET /api/v1/organizations/<org>/automation/runs/<run>/jobs
GET /api/v1/organizations/<org>/automation/runs/<run>/progress  (text/event-stream)
```

Record the run's current version and safe error code. An OWNER/ADMIN/MANAGER can request a reviewed safe retry:

```text
POST /api/v1/organizations/<org>/automation/jobs/<dead-event>/retry
Content-Type: application/json
X-CSRF-Token: <current token if using cookies>

{"version":<current run version>,"reason":"Transient provider connection recovered; reviewed tool and usage records"}
```

Do not retry a rejected quote, invalid schema, exhausted budget, stage with a successful tool, or unknown sandbox delivery. RETRY_UNSAFE is intentional. Never reset the database, clear completed tool evidence, alter approved snapshots or call Redis Job.retry directly to bypass controls. Cancellation uses POST `/jobs/<event>/cancel` or the existing `/runs/<run>/cancel`; check the resulting durable status rather than assuming deleting a Redis entry cancels active work.

After a run reaches COMPLETED with actual human approval, explicitly enable local sandbox mode on API and worker. POST `/runs/<run>/sandbox-email` with `{}` and Idempotency-Key. In Mailpit inspect the captured draft and `X-AgentFlow-Delivery-Id`; replaying the request returns the same delivery ID. All To recipients are `sandbox@agentflow.example`. Disable SANDBOX_EMAIL_ENABLED and restart services after the demo. No real customer message is sent.

To schedule an internal reminder, POST `/runs/<run>/follow-ups` with `{"at":"<future UTC ISO timestamp>"}` and Idempotency-Key. Observe its PENDING→SUCCEEDED delivery and exactly one followup.ready AuditLog record. Cancelling before due time suppresses it. This does not implement an external email cadence.
