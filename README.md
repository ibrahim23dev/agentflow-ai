# AgentFlow AI

AgentFlow AI modular monolith with the Phase 1 infrastructure and database/password-authentication layer. See the [implemented auth, tenancy and schema contract](docs/database-authentication.md) and [current verification](docs/database-auth-verification.md). The bounded six-agent workflow now runs through a durable outbox and BullMQ worker. See [runtime setup, contracts and trade-offs](docs/agent-runtime.md). Email sending remains outside scope.

## Requirements

- Node.js 24.18.0 (see `.node-version`) and pnpm 11.13.0.
- Docker with Compose and access to its daemon.
- Ports 3000 (web), 3001 (API), 3002 (worker probes), 15432 (PostgreSQL), 16379 (Redis), or configured alternatives.

```sh
corepack enable
corepack prepare pnpm@11.13.0 --activate
test -f .env || cp .env.example .env
# On a new setup, replace the two PostgreSQL password placeholders and matching URL passwords.
# Preserve existing .env credentials if local volumes have already been initialized.
# URL-encode passwords when placing them inside DATABASE_URL/MIGRATION_DATABASE_URL.
pnpm install --frozen-lockfile
pnpm infra:up
pnpm db:validate
pnpm db:migrate
pnpm dev
```

`pnpm dev` builds shared packages and backend applications, then runs Next dev plus TypeScript/node watchers for the API and worker. Shared package changes require rebuilding those packages and restarting the affected processes. The root `.env` is loaded by server packages; never add it to Git. No real OpenAI key or model is required for this phase. Use separate terminals for the checks below while development servers run.

Local database initialization creates `agentflow_app` without superuser, role creation, database creation or RLS bypass. The bootstrap `agentflow_migration` identity is a **local-only database administrator**. Production must use separately provisioned least-privilege migration/runtime credentials and provide migration credentials only to migration jobs. The init script runs only on a new volume; changing passwords in `.env` does not change an existing database role. Reconfigure existing roles explicitly rather than deleting data to fix credentials.

Compose starts local dependencies only. It pins official image digests, persists data in named volumes, binds ports to loopback, and configures Redis AOF/`noeviction`. Its unauthenticated Redis is for local use; production requires private networking and authenticated/TLS connections (`rediss://` supported). `pnpm infra:down` stops dependencies and preserves volumes. Removing volumes is destructive and is not part of setup or checks.

## Workspace

| Workspace            | Responsibility                                                                                                                                  |
| -------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| `apps/api`           | NestJS ESM modules: runtime configuration, PostgreSQL, Redis/BullMQ and health; global validation, problem errors, logging and rate limit guard |
| `apps/web`           | Next.js App Router shell, Tailwind CSS and TanStack Query provider                                                                              |
| `apps/worker`        | Separate BullMQ processor, probe HTTP server and bounded graceful shutdown                                                                      |
| `packages/database`  | Prisma 7 generated ESM client with `PrismaPg` adapter and bounded pg pool                                                                       |
| `packages/contracts` | Zod health/problem/infrastructure-job contracts                                                                                                 |
| `packages/ai`        | Responses providers, strict tools, structured handoffs and versioned prompts                                                                    |
| `packages/domain`    | Shared durable automation runtime and trusted tenant-scoped tools                                                                               |
| `packages/config`    | Zod environment validation, structured logger and producer/worker Redis options                                                                 |

Prisma uses `prisma.config.ts` for CLI connection configuration and `provider = "prisma-client"` with explicit generated output. `DATABASE_URL` is passed into `PrismaPg` at runtime. CLI/client/adapter are all pinned to 7.10.1. The schema now contains the 22 requested models, tenant-safe composite relationships and seven additive migrations with RLS and integrity constraints. Generated clients are ignored and regenerated during package builds. Tenant operations now use membership-derived transaction contexts and forced RLS; User and RefreshSession remain global authentication records.

## Endpoints and behavior

- Web: <http://localhost:3000>
- API liveness: <http://127.0.0.1:3001/api/v1/health/live>
- API readiness: <http://127.0.0.1:3001/api/v1/health/ready>
- Swagger UI: <http://127.0.0.1:3001/api/docs>
- OpenAPI JSON: <http://127.0.0.1:3001/api/openapi.json>
- Worker liveness/readiness: <http://127.0.0.1:3002/health/live> and <http://127.0.0.1:3002/health/ready>

Liveness is independent of dependencies. API and worker readiness check PostgreSQL and Redis; the worker also checks its processing loop. Unavailable dependencies return 503 with minimal public information. Neither endpoint calls the AI provider; provider failures are recorded on individual runs. Restrict probe endpoints at production ingress.

`SWAGGER_ENABLED` defaults to false; `.env.example` enables it locally. Do not expose internal docs publicly in production. All API requests receive an `X-Request-Id`; a bounded safe supplied ID is reused, otherwise one is generated. Request logs record method, path, duration and status, never bodies, query strings, headers or raw provider exceptions. Unhandled errors return redacted `application/problem+json` with a request ID. JSON/form bodies are limited to 128 KiB. The global Zod pipe validates DTO classes exposing a static `schema`; the health query schema rejects unknown query parameters.

CORS uses exact comma-separated `CORS_ORIGINS`; an empty value disables cross-origin access. Credentials are disabled by default. `TRUST_PROXY_HOPS=0` ignores forwarded IP headers; set a positive value only when every request passes through a controlled proxy chain. Bind hosts explicitly when deploying containers.

A Redis-backed atomic fixed-window guard applies to controller endpoints except exact health probe paths. `RATE_LIMIT_MAX` and `RATE_LIMIT_WINDOW_SECONDS` are configurable engineering defaults, not commercial quotas. State is shared across API replicas using the same queue prefix; Redis failure fails protected operations closed with 503. Exceeded budgets return 429 and `Retry-After`. Swagger static routes are disabled by default and outside the controller guard; protect them at ingress if enabled. Authentication, scoped catalog/customer reads and approval concurrency endpoints are now present; login has its own Redis-backed brute-force limit.

The worker consumes the isolated foundation and automation queues. A bounded outbox dispatcher publishes event IDs; PostgreSQL resolves membership, tenant and current workflow version. Queue messages and model arguments cannot assign tenant authority. Active leases, fencing and unique business keys reject duplicates and stale writes. Approval waits release the worker.

Default `AI_PROVIDER=mock` requires no API key. An OWNER/ADMIN must explicitly publish a pricing configuration before intake; there is no default quotation currency or rounding policy. See [configuration and request examples](docs/agent-runtime.md#api-and-local-use). The web application remains a shell; use authenticated API calls for this phase.

## Checks

```sh
pnpm format:check
pnpm lint
pnpm typecheck
pnpm build
pnpm test
pnpm test:agents        # Deterministic agents + real isolated PostgreSQL/Redis; same test URLs as auth.
pnpm test:auth
pnpm test:integration   # Requires running Compose dependencies; uses a unique queue prefix.
pnpm exec playwright install chromium
pnpm test:e2e          # Requires pnpm build; starts its own production web server on 13000.
pnpm health:check      # Requires the development API and worker to be running.
```

Unit/HTTP tests use compiled ESM with Jest and mocked dependencies. Integration checks use the actual restricted PostgreSQL runtime role and Redis, start isolated API processes on 13001/13003 and a worker on 13002, check live health/OpenAPI and unavailable-database readiness, complete/reject infrastructure jobs and check SIGTERM shutdown. They fail rather than silently skip missing services. Playwright checks the production web shell; it does not claim workflow/tenant coverage. Review [Phase 1 verification](docs/phase-1-verification.md) for the actual commands/results observed during implementation.

For individually managed production processes, build first, inject the appropriate environment externally, then use:

```sh
pnpm --filter @agentflow/api start
pnpm --filter @agentflow/worker start
pnpm --filter @agentflow/web start
```

Production hosting, application container images, CI deployment, commercial policies and operational deployment hardening remain deferred. The current foundation is not a production-ready multi-tenant product. Design rationale and later acceptance gates are in [architecture](docs/architecture.md) and the [roadmap](docs/development-roadmap.md).

## Dependency choices

Stable exact versions and transitive integrity are recorded in `pnpm-lock.yaml`; strict peer checks are enabled. Prisma 8 release candidates are deliberately excluded. Official docs were checked for [Prisma 7 PostgreSQL/ESM setup](https://www.prisma.io/docs/guides/upgrade-prisma-orm/v7), [Nest compatibility](https://docs.nestjs.com/faq/versions), [Next installation](https://nextjs.org/docs/app/getting-started/installation), [BullMQ Redis connections](https://docs.bullmq.io/guide/connections), [OpenAI SDK](https://github.com/openai/openai-node) and [pnpm settings](https://pnpm.io/settings).

ESLint 10 uses the official Next plugin directly because the bundled Next preset pulls plugins whose peer ranges stop at ESLint 9. No forced peer overrides are used. The workspace uses pnpm 11's explicit `allowBuilds` policy: Prisma engine scripts are permitted, telemetry and optional native builds are disabled. Packages must be at least 24 hours old; OpenAI 7.79.0 was selected instead of the newer patch that did not meet that floor. These checks establish reproducibility/compatibility, not a guarantee that dependencies have no vulnerabilities.

Targeted security overrides pin `@prisma/config > effect` to 3.22.1 and `bullmq > semver` to 7.8.6, addressing [GHSA-7589-6fvf-x4pw](https://github.com/advisories/GHSA-7589-6fvf-x4pw) and [GHSA-rfgr-cjwv-66j6](https://github.com/advisories/GHSA-rfgr-cjwv-66j6). These replace exact upstream transitive pins; remove them once upstream packages include the fixes. Prisma configuration/generation and real BullMQ processing are rechecked with the patched tree.

## Authentication and demo data

Generate independent AUTH_JWT_SECRET and CSRF_SECRET values (at least 64 characters) in ignored `.env`. Do not use example placeholders in production. Set `AUTH_COOKIE_SECURE=false` only for local HTTP; production requires Secure cookies and HTTPS. Configure CORS_ORIGINS for trusted browser origins and `CORS_CREDENTIALS=true` for credentialed cross-origin development.

After `pnpm db:migrate`, set an explicit `DEMO_PASSWORD` in `.env`, then run `ALLOW_DEMO_SEED=true pnpm db:seed`. Seed data uses fictional `.example` identities in two organizations, preserves existing records/passwords and creates no refresh credentials. See the [complete setup and role matrix](docs/database-authentication.md).

To use cookie login, first GET `/api/v1/auth/csrf`, then POST `/api/v1/auth/login` with cookies, an allowlisted Origin and the returned token in X-CSRF-Token. Retain the replacement CSRF token after login/refresh. Browser credentials are HttpOnly cookies; no refresh token is returned in JSON.

`pnpm test:auth` requires an already-created isolated `agentflow_auth_test_*` database and AUTH_TEST_DATABASE_URL / AUTH_TEST_MIGRATION_DATABASE_URL. You may put those URLs in ignored `.env.auth-test`. The script refuses development/non-test targets, runs additive migrations and retains fixtures in a fresh namespace. It never resets or deletes a database.

## Agent verification and optional live smoke

[Agent verification](docs/agent-runtime-verification.md) records the actual results. `pnpm test:agents` uses the same explicitly isolated `agentflow_auth_test_*` URLs described above, applies forward migrations and retains fictional fixtures. It never resets a database. Normal tests use deterministic mocks or an in-memory SDK transport and make no OpenAI requests.

Only if you intentionally authorize a billed synthetic API request, configure server-only `OPENAI_API_KEY` and a model supporting Responses function calling and structured outputs, then run:

```sh
RUN_OPENAI_SMOKE=true pnpm test:ai:live
```

The smoke uses canned tool results, no database, at most four provider turns/four tool calls, 512 output tokens per call and a 60-second deadline. It stops after reported usage exceeds 20,000 tokens; this is a post-response guard, not a guaranteed billing cap. Do not enable this flag in ordinary CI.

## Asynchronous workflow queues and recovery

The worker now consumes `inbound-requests`, `agent-execution`, `quotation-processing`, `notifications` and `follow-ups` in addition to foundation probes. PostgreSQL records delivery attempts, leases, dead letters and safe recovery; the earlier automation queue is retired. Stop old worker versions before upgrading, run `pnpm db:migrate` and restart workers. No Redis flush or database reset is required.

See [queue contracts, progress SSE and operational trade-offs](docs/asynchronous-workflows.md), [failure recovery demonstration](docs/failure-recovery-demo.md) and [current asynchronous verification](docs/async-verification.md). Follow-ups are explicitly scheduled internal reminders. Real customer email delivery is unavailable and disabled by default.

```sh
docker compose --profile sandbox up -d mailpit
pnpm test:async  # Requires isolated auth-test URLs; exercises real Redis interruption and worker restart.
```

Mailpit is available at <http://127.0.0.1:18025>. Optional `SANDBOX_EMAIL_ENABLED=true` on both API/worker enables explicit captures of approved completed drafts to the fixed `sandbox@agentflow.example` recipient. No customer delivery occurs. The default remains false. Five per-queue concurrency settings and bounded retry/timeout controls are listed in `.env.example`.
