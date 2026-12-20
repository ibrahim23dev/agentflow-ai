# Asynchronous workflow verification

Executed locally on 2026-12-21 using Node 24.18.0, pnpm 11.13.0, existing PostgreSQL 17/Redis 8 and local Mailpit v1.27.10 pinned by digest. The retained BullMQ 5.81.6 API supports exponential backoff with jitter. No npm dependency was added; the official OpenAI SDK remains 7.79.0. Tests do not call OpenAI.

| Executed command | Actual result |
| --- | --- |
| `pnpm lint` | Passed, zero warnings |
| `pnpm typecheck` | Passed strict TypeScript in all application/package workspaces |
| `pnpm build` | Passed all 8 application/package workspaces including Next production build |
| `pnpm test` | 2 Jest suites / 18 tests passed; includes official SDK with mocked HTTP transport |
| `pnpm test:async` | 11 integration groups passed against restricted PostgreSQL, real Redis, actual API/worker processes and Mailpit |
| `pnpm test:agents` | 12 existing agent integration groups passed with the five-queue worker |
| `pnpm test:auth` | 14 authentication/authorization/RLS integration groups passed |
| `pnpm test:integration` | Passed real DB role, shared Redis rate limits, API/worker health/readiness/correlation/OpenAPI, dependency-down readiness, BullMQ validation and graceful SIGTERM |
| `pnpm test:e2e` | 1 production web-shell Playwright test passed |
| `pnpm db:migrate` | Applied only additive migrations 005, 006 and 007 to existing local development database; test database received them first |
| Database-package `prisma migrate diff --from-config-datasource --to-schema prisma/schema.prisma --exit-code` | No difference detected |

## Failure coverage and evidence

The 11 asynchronous groups cover:

1. Queue routing, concurrent/stale delivery and one lead/quotation per run. A committed workflow transition without delivery acknowledgment is reconciled without re-execution. Completed execution deliveries cannot cancel later work.
2. Actual Mailpit capture with fixed sandbox recipient, repeat notification request/delivery, disabled-mode rejection and refused retry after a send starts.
3. Actual Mailpit capture followed by simulated lost acknowledgment: exactly one matching captured message, DEAD/DELIVERY_UNKNOWN, no resend on duplicate execution or manual retry.
4. Scheduled internal reminder, one audit notification, cancellation and tenant/role isolation for inspection and recovery.
5. Deterministic OpenAI-timeout-equivalent failure: durable dead letter/unknown usage; reviewed retry of an untouched stage succeeds without duplicating a lead or discarding historical usage.
6. Simulated transient rate limit with Retry-After: bounded retry, retained uncertain reservation.
7. Schema-invalid model output: terminal safe error and refused uncontrolled regeneration.
8. Actual human rejection: no communication draft or sandbox notification scheduling.
9. Real authenticated API inspection and SSE content-type/progress frame; direct individual job inspection is tenant scoped.
10. Real Redis TCP connection interruption through a dedicated fault proxy: worker readiness fails, API intake persists in PostgreSQL, reconnection completes, actual duplicate BullMQ job produces one lead.
11. Actual SIGKILL during CRM inference and new worker process: simulated elapsed deadline expires leases, recovered execution fails closed, no speculative lead/quote created.

The restart test advances timestamps only in its fictional test run rather than waiting the entire configured deadline. Redis service/container was never stopped or flushed. The provider faults are deterministic simulations, not real OpenAI failures. The acknowledgment test sends to Mailpit, then drops the response in its test-only transport wrapper. No real customer delivery occurred. Mailpit captures and fictional database namespaces remain for review.

The restart test exposed a stale Redis lock delaying recovery; persisted delivery-attempt IDs now allow a fresh queue delivery after DB lease expiry. Reconciliation covers the separate crash window after workflow commit. Live work is prioritized over historical acknowledgment backlog. These choices were verified in the integration harness; this does not constitute a multi-host chaos/load campaign or an exactly-once inference claim.

## Limits and operational scope

Real OpenAI smoke was not enabled or executed. Live extraction quality, model/account availability, provider billing and privacy eligibility remain unverified. Production delivery is not implemented; sandbox mode defaults off and only accepts fixed local Mailpit URLs/recipient. Unknown delivery is deliberately not retryable. Follow-ups are internal audit reminders, not a customer email cadence. SSE streams authoritative one-second snapshots; the web shell has no workflow dashboard, and its existing browser test does not prove such UI coverage.

No database reset/deletion, migration rewrite, volume removal, deployment or Git commit was performed. The 22 business models, tenant-safe foreign keys and 20 forced-RLS tables remain. Forward migration history now contains seven entries; migrations 006/007 refine delivery discovery without adding models. Existing `.env` credentials remain ignored. Jest's experimental VM-modules and Playwright's color-environment notices did not fail their suites.

See [contracts and trade-offs](asynchronous-workflows.md) and [repeatable failure demo](failure-recovery-demo.md).
