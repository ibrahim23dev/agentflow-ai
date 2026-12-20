# Agent runtime verification

Executed locally on 2026-12-20. These are observed results, not production or live-model quality claims. Node 24.18.0, pnpm 11.13.0, PostgreSQL 17, Redis 8; exact dependencies remain pinned in the lockfile, including Prisma CLI/client/adapter 7.10.1, OpenAI SDK 7.79.0 and Zod 4.6.7. No new external dependency release was selected for this phase.

| Executed check                                                                                                  | Actual result                                                                                                                                                          |
| --------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `pnpm install --frozen-lockfile`                                                                                | Passed across all 9 workspace projects, lockfile unchanged by frozen install                                                                                           |
| `pnpm format` then `pnpm format:check`                                                                          | Passed                                                                                                                                                                 |
| `pnpm lint`                                                                                                     | Passed, zero warnings                                                                                                                                                  |
| `pnpm typecheck`                                                                                                | Passed all applications and shared packages in strict mode                                                                                                             |
| `pnpm build`                                                                                                    | Passed all 8 application/package workspaces, including Next production build                                                                                           |
| `pnpm test`                                                                                                     | 2 Jest suites, 18 tests passed                                                                                                                                         |
| `pnpm test:agents`                                                                                              | 12 deterministic integration groups passed against actual restricted PostgreSQL, Redis, authenticated API and BullMQ worker                                            |
| `pnpm test:auth`                                                                                                | All 14 existing authentication/authorization/isolation integration groups passed                                                                                       |
| `pnpm test:integration`                                                                                         | Passed real Prisma restricted role, shared Redis rate limits, API/worker health/OpenAPI/correlation, dependency-down readiness, BullMQ validation and SIGTERM shutdown |
| `pnpm test:e2e`                                                                                                 | 1 Playwright production web-shell test passed                                                                                                                          |
| `pnpm db:migrate`                                                                                               | Applied only additive migration `202612200004_agent_runtime` to existing local development database                                                                    |
| `prisma migrate diff --from-config-datasource --to-schema prisma/schema.prisma --exit-code` in database package | Passed; no difference detected                                                                                                                                         |
| `pnpm audit --prod`                                                                                             | No known vulnerabilities reported at execution time                                                                                                                    |
| Disabled live smoke subprocess                                                                                  | Exit 1 with explicit disabled message; no API request made                                                                                                             |

## Agent integration coverage

1. Six agent stages produce a grounded quotation for fictional `2 x DEMO-001`, Decimal total 251.0000 MYR, then wait for a different authorized human. No draft exists before approval. Completion records six prompt-pinned agent runs, usage and a canonical unsent draft.
2. Concurrent intake, repeated/stale deliveries and idempotency replay preserve one lead/quotation/approval per run; changed input conflicts.
3. Other-organization workflow/product references and membership access are rejected by tenant-scoped services and RLS.
4. Untrusted instructions cannot skip approval; SQL tools and model-provided monetary fields are rejected.
5. Unknown product/customer, missing inventory evidence when required and insufficient stock stop for human input. Unknown customer remains a proposal rather than automatic creation.
6. Pre-call token reservations, global/per-agent tool limits and maximum model turns stop work at bounded limits.
7. Transient provider errors retry within the application budget; uncertain usage remains reserved. Refusal does not retry; exhausted retries stop safely.
8. A hung provider that ignores AbortSignal is bounded by the application deadline; cancellation fences late provider results and terminates running attempts.
9. Human rejection creates no communication continuation or ready draft.
10. Strict output schemas reject an extra private-reasoning field without recording its sentinel; structured verification ERROR findings persist in NEEDS_INPUT.
11. Decimal HALF_UP/HALF_EVEN behavior and currency rejection are authoritative; simulated expired lease conservatively fails closed without creating business effects.
12. A real cookie-authenticated API, outbox dispatcher and BullMQ worker complete an approved mock workflow with the OpenAI key empty.

Jest's four additional provider tests use the **official SDK with an in-memory fetch transport**, not a live API. They verify strict function schemas, Responses structured text output, matching call-ID result replay, `store:false`, no parallel calls, refusal/incomplete handling, explicit transient retry classification with SDK retries disabled, mock extraction and rejected injected fields. The other 14 Jest tests preserve existing foundation coverage.

## Data and limitations

Agent/auth tests explicitly target the existing isolated `agentflow_auth_test_20261220` database through ignored test URLs. They use new fictional namespaces and retain fixtures. Forward migration #4 was applied there before the deterministic tests, then to local development. No database was reset/deleted and no existing migration was rewritten. PostgreSQL RLS/composite-FK and approval constraints remain in place. Test processes use separate ports/queue prefixes; production services were not deployed.

The real OpenAI smoke **was not executed**. Only its opt-in gate was tested. Live model feature availability, extraction quality, stochastic consistency, real token/cost behavior and provider privacy eligibility remain unverified. Normal test results cannot establish these. See [the runtime](agent-runtime.md) and [README smoke instructions](../README.md#agent-verification-and-optional-live-smoke) before deliberately enabling a billed synthetic request.

No soak/load testing, multi-host chaos campaign, external-mail delivery, UI workflow coverage, production migration rollout or deployment validation is claimed. Crash recovery coverage simulates lease expiry; duplicate/cancellation tests exercise concurrency in the local database. Token reservations are conservative estimates rather than an exact billing guarantee. The existing Playwright test covers only the web shell. Jest reports Node's experimental VM-modules warning; Playwright reports the environment's NO_COLOR/FORCE_COLOR warning; neither failed its suite.
