# AgentFlow AI architecture

Status: target architecture and original review evidence, checked 2026-12-20. Phase 1 foundation is now authorized; see [implementation verification](phase-1-verification.md) for current implementation scope and results. The subsequent database/password-authentication layer is described in [its authoritative implementation contract](database-authentication.md); full workflow execution remains deferred.

## Evidence and scope

At initial architecture inspection, the repository contained only `.git`, had no commits, and had no package manifests, lockfile, source, tests, existing instructions or deployment configuration. Inspection found macOS 27.2.1 arm64, Node v24.18.0, pnpm 11.13.0, npm 11.16.0, Corepack 0.35.0, Docker CLI 29.7.2 and Compose v5.3.1. Docker daemon access returned permission denied; this does not establish whether the daemon is running. `psql` and `redis-server` are not installed on PATH. Containers, database connectivity, package installation and application tests have not been executed.

Confirmed requirements: the requested technology stack, modular monolith, separate worker, organization tenancy, RBAC, background events, human approval and auditable specialized agents. The use case ends with a prepared email response. Automatic sending, mailbox integration, commercial policies and deployment provider are not confirmed requirements.

Proposed MVP defaults below are reviewable design choices, not claimed business requirements. Open decisions are listed in the [roadmap](development-roadmap.md).

## MVP boundary

An authenticated organization member submits a sales request as text in the UI or authenticated REST API. A fixed workflow extracts customer intent, creates a lead associated with that request, retrieves organization products, prepares a quote from authoritative prices, runs deterministic checks, requests human approval, and prepares an email draft after approval. Users can inspect progress, inputs, validated outputs, failures and approval history.

Proposed supporting capabilities: organization membership with fixed roles; manually maintained product catalog; explicit versioned quote revisions; approval/rejection; bounded retry and human recovery; tenant-scoped audit views. Currency, required customer fields, rounding and applicable business rules must be confirmed before quote functionality is accepted. Until configured, missing policies block processing rather than use invented values.

Optional later: mailbox/webhook ingestion, attachments/OCR, email sending, CRM/ERP integration, inventory reservation, tax engines, multi-currency conversion, custom workflow builder, vector retrieval, billing, enterprise SSO, custom roles, notifications and multiple approval stages. Password login is now explicitly required; OIDC is a possible future integration.

## System boundaries

```mermaid
flowchart LR
  U[Organization user] --> G[Same-origin TLS gateway]
  G --> W[Next.js App Router]
  G --> A[NestJS REST API]
  I[Password authentication module] --> A
  A --> P[(PostgreSQL)]
  P --> O[Outbox dispatcher in worker]
  O --> R[(Redis / BullMQ)]
  R --> B[NestJS background worker]
  B --> P
  B --> L[OpenAI Responses API]
  W -->|API via gateway| G
  A --> T[Structured logs and metrics]
  B --> T
```

The diagram's browser API calls use the same gateway origin; the web server does not own domain writes. Production hosting is undecided. Compose provides local services, not high availability.

Target workspace (Phase 1 creates three apps and four shared packages; `packages/domain` remains deferred):

```text
apps/web                 Next.js App Router; Tailwind; shadcn/ui; TanStack Query
apps/api                 NestJS HTTP bootstrap, authentication and controllers
apps/worker              NestJS application context; dispatcher, processors, recovery
packages/domain          NestJS modules and application services shared by API/worker
packages/database        Prisma client, repositories, migrations, tenant transactions
packages/contracts       Zod request/response/event schemas; no database or secrets
packages/ai              Responses adapter, prompt/schema versions, bounded tools
packages/config          validated server configuration and shared tooling presets
docs/                    architecture and operational decisions
```

Module ownership: Identity/Organizations owns memberships and sessions; Intake owns requests; Leads owns lead records; Catalog owns products; Quotations owns revisions and monetary calculations; Policies owns rule configuration and validation; Workflows owns execution transitions and outbox; Approvals owns decisions; Communications owns drafts; Audit owns append-only event creation/query. Modules expose application services, not raw repositories. Cross-module business changes run through a coordinator with one database transaction. Dependencies follow workflow -> module interfaces -> infrastructure adapters; domain rules do not depend on HTTP, BullMQ or OpenAI.

## Runtime and dependency baseline

These are selected release lines, not installed dependencies or a verified lockfile. Check current patches, engines, peer dependencies and security advisories at scaffolding; pin exact versions and image digests then. Never use floating `latest` in reproducible builds. No claim of end-to-end compatibility is possible before the milestone-0 smoke build.

| Dependency           | Proposed baseline                                                                                        | Evidence and compatibility decision                                                                                                                                                                                                                                                                                                                                                |
| -------------------- | -------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Node.js              | 24 LTS; retain observed 24.18.0 if still security-current                                                | Common runtime for API, worker, web and CI. Meets the documented requirements below.                                                                                                                                                                                                                                                                                               |
| pnpm                 | 11.13.0 initially                                                                                        | Installed toolchain; pin `packageManager`. Official docs now describe 12 as current, but also identify JavaScript pnpm 11; avoiding an unrelated toolchain migration is deliberate. Reassess support/advisories before install. [Installation](https://pnpm.io/installation).                                                                                                      |
| Next.js / React      | Next 16.x; matched React and React DOM 19.x                                                              | Next 16 is listed as Active LTS; React 19 recommended. Match React type packages. [Support](https://nextjs.org/support-policy), [React support](https://nextjs.org/docs/messages/react-version).                                                                                                                                                                                   |
| NestJS / RxJS        | Nest core/common/platform-express/testing 12.x aligned; RxJS 7.x                                         | Current compatibility docs list Nest 12; Node 24.18 also clears CLI's 24.15 floor. Companion packages have independent versions: verify peers. [Versions](https://docs.nestjs.com/faq/versions), [migration](https://docs.nestjs.com/migration-guide).                                                                                                                             |
| TypeScript           | 5.9.x; `strict: true` in every workspace                                                                 | Clears Prisma and Zod requirements. Use NodeNext in backend packages and bundler resolution in Next; do not force one module-resolution setting everywhere.                                                                                                                                                                                                                        |
| Prisma               | Stable 7.x; CLI/client/adapter-pg same exact release; `pg` matching adapter peers                        | Prisma 8 is documented as a release candidate; avoid adopting it through `latest`. Prisma 7 uses ESM and a driver adapter for direct connections. [v7](https://www.prisma.io/docs/orm/v7), [upgrade](https://www.prisma.io/docs/guides/upgrade-prisma-orm/v7), [requirements](https://www.prisma.io/docs/orm/v7/reference/system-requirements).                                    |
| PostgreSQL           | 17.x, latest supported patch                                                                             | Conservative supported server, no need for newest-major features. Explicitly supported by Prisma 7. [Matrix](https://www.prisma.io/docs/orm/v7/reference/supported-databases), [server lifecycle](https://www.postgresql.org/support/versioning/).                                                                                                                                 |
| Redis / BullMQ       | Redis 8.x candidate; BullMQ 5.x, direct library adapter                                                  | Use requested Redis backend. Official BullMQ documentation includes v5; exact Redis minor/client interoperability remains a real-service smoke-test gate. Avoid a Nest queue wrapper unless its peers accept Nest 12. [BullMQ](https://docs.bullmq.io/), [connections](https://docs.bullmq.io/guide/connections), [Redis docs](https://redis.io/docs/latest/develop/get-started/). |
| OpenAI SDK           | Stable `openai` release resolved at scaffolding                                                          | Require Responses API, Zod 4-compatible helpers and Node 24 support; exact version not yet selected. Do not invent SDK/model identifiers. [Official SDK](https://github.com/openai/openai-node), [Structured Outputs](https://developers.openai.com/api/docs/guides/structured-outputs).                                                                                           |
| Tailwind / shadcn/ui | Tailwind 4.x, corresponding PostCSS integration; current stable shadcn CLI resolved/pinned at generation | React 19/Tailwind 4 supported; generated components are maintained source. Record generated dependencies. [Next guide](https://tailwindcss.com/docs/installation/framework-guides/nextjs), [shadcn compatibility](https://ui.shadcn.com/docs/tailwind-v4).                                                                                                                         |
| TanStack Query / Zod | Query 5.x / Zod 4.x                                                                                      | React Query requires React 18+; Zod requires strict TypeScript and tests TS 5.5+. [Query install](https://tanstack.com/query/latest/docs/framework/react/installation), [Zod](https://zod.dev/).                                                                                                                                                                                   |
| Jest / Playwright    | Jest 30.x; stable Playwright 1.x resolved/pinned with matching browser image                             | Jest ESM remains experimental; prove backend decorators, Prisma imports and tests together. Test compiled backend ESM rather than assuming ts-jest supports the selected major. [Jest ESM](https://jestjs.io/docs/30.0/ecmascript-modules), [Jest](https://jestjs.io/docs/getting-started), [Playwright](https://playwright.dev/docs/intro).                                       |
| Docker Compose       | Compose v2+ specification; installed v5.3.1 CLI                                                          | Use supported Compose specification without legacy top-level `version`; verify commands once daemon access is available. [Compose spec](https://docs.docker.com/reference/compose-file/).                                                                                                                                                                                          |

Official pages may track different release channels. Version-specific docs take precedence over generic quickstarts. The exact SDK, Playwright and generator versions are deliberately unresolved, not assumed compatible. Installation review must record exact versions, engines/peers, licenses and any vulnerabilities; do not override peer conflicts to force a successful install.

## Decisions and trade-offs

1. **Modular monolith with two backend bootstraps.** Shared domain logic and one transaction boundary simplify correctness. Worker and API deploy/scale separately from the same release; enforce module imports to prevent erosion. Microservices would add distributed consistency and deployment overhead before demonstrated need.
2. **PostgreSQL is the workflow authority.** Redis carries wake-ups, not the only record of work. A transactional outbox avoids committing a request without recording its execution intent. At-least-once delivery requires idempotent consumers and recovery scans; no exactly-once claim.
3. **Shared-schema tenancy.** Organization columns, composite foreign keys, scoped repositories and PostgreSQL RLS give layered isolation. This is cheaper than per-tenant databases but needs rigorous adversarial tests and careful tenant transaction context.
4. **Fixed, sequential workflow.** Specialized agents have narrow contracts; a deterministic coordinator chooses transitions. This is easier to audit than autonomous delegation. Parallel agent execution and a workflow builder are optional later.
5. **Human approval binds immutable content.** Approval records reference exact quote revision and validation policy version. Repricing or edits invalidate pending approval; worker continuation rechecks state. This adds revision management but prevents approving one artifact and using another.
6. **Server-owned pricing and policy.** AI extracts and drafts; deterministic services calculate and validate. Structured output is a syntax constraint, not a correctness guarantee.
7. **One API authority.** Next renders UI and manages client state; Nest authorizes every operation. TanStack Query keys include organization and resource; clear caches on switch/logout. Tenant data is never globally cached by Next.
8. **ESM backend.** Fits Prisma 7 and Nest 12; Jest interoperability is an early gate. Keep decorator metadata enabled and validate dependency injection from compiled output. Avoid an unverified transformer stack.

## Durable execution

```mermaid
sequenceDiagram
  participant U as User
  participant A as API
  participant D as PostgreSQL
  participant O as Worker dispatcher
  participant Q as BullMQ
  participant B as Processor
  U->>A: Submit request + idempotency key
  A->>D: Transaction: request, run, audit, outbox, response record
  A-->>U: 202 + run location
  O->>D: Lease pending outbox rows
  O->>Q: Add event using stable event ID
  O->>D: Mark published after enqueue
  Q->>B: Deliver event (may repeat)
  B->>D: Claim step with lease and fencing version
  B->>B: Execute bounded agent or deterministic service
  B->>D: Transaction: output, next state, audit, outbox
  B->>D: Pause at approval; no waiting job
  U->>A: Approve expected revision
  A->>D: Transaction: decision, state, audit, continuation outbox
  O->>Q: Enqueue continuation
  Q->>B: Resume draft generation
  B->>D: Persist email draft and completed run
```

Dispatcher claims use short leases/`SKIP LOCKED`; publishing outside the transaction can duplicate events after a crash. Stable job IDs reduce duplicates; database transition guards remain authoritative even after Redis jobs expire. Each step uses a persisted attempt/lease and monotonically increasing fencing version; an expired worker cannot commit late output. Do not hold database transactions open during network/model calls. Multiple dispatchers/processors are safe only after concurrency tests.

Run states: `QUEUED -> RUNNING -> WAITING_APPROVAL -> RUNNING -> COMPLETED`; `RUNNING -> NEEDS_INPUT`, `RUNNING -> FAILED`, and rejection to `REJECTED`. Bounded retry waits are persisted on the step. `NEEDS_INPUT` and `FAILED` can resume only through authorized actions with validated corrections; revision-dependent steps are invalidated. No email draft is exposed as ready before completion. Rejected runs are terminal in MVP; a new request starts a new run.

## Operations and failure handling

| Scenario                                               | Required behavior                                                                                                                |
| ------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------- |
| DB unavailable during submission                       | No 202 before durable commit; return retryable 503. Client retries same key.                                                     |
| Redis unavailable                                      | Persist accepted work/outbox; show queued state; dispatcher retries with backoff; alert on oldest pending age.                   |
| Enqueue succeeds but acknowledgement is lost           | Redelivery is safe through DB event/step guards.                                                                                 |
| Worker dies before/after an external call              | Recover expired lease; late commits rejected; model call may repeat and incur extra cost.                                        |
| Redis data loss                                        | Reconcile unfinished runs and waiting retries against DB and re-enqueue; completed effects must not repeat.                      |
| Model refusal, malformed/incomplete output or timeout  | Separate failure codes; bounded retries only when appropriate; escalate to needs-input/failure without fabricated output.        |
| Product missing, currency mismatch or undefined policy | Needs-input; no quote submitted for approval.                                                                                    |
| Quote updated or concurrent decisions                  | Version conflict; invalidate pending approval; only one decision transaction wins.                                               |
| Deployment during processing                           | Drain workers on SIGTERM; lease recovery handles interruption; API/worker support adjacent event schema versions during rollout. |

Local Compose should include web, API, worker, PostgreSQL and Redis with named volumes, health checks, private service networking and explicit development ports. Redis uses AOF and `noeviction`; separate cache Redis later if needed. [BullMQ production guidance](https://docs.bullmq.io/guide/going-to-production).

Production proposal: long-lived container services, managed PostgreSQL with PITR, private persistent Redis, TLS ingress, secret manager, separate migration identity and per-process DB pool limits. Choose provider, region, retention, availability targets and recovery objectives before release. Do not derive production sizing from unspecified workload.

Observe request/run/event/step IDs, tenant-safe actor IDs, queue lag, outbox age, run duration, retry/failure rates, worker heartbeat, DB pool saturation and per-organization token/cost usage. Alert thresholds need an agreed load/latency budget. Liveness checks process health; API readiness checks DB, and worker readiness checks DB/Redis. OpenAI outage degrades runs rather than taking the entire API offline.

MVP acceptance: the reviewed end-to-end request reaches an approved draft, all actions have tenant-scoped audit provenance, rejected/unapproved work never produces a ready draft, duplicate deliveries do not duplicate business effects, and the tenant/concurrency/recovery gates in [testing](testing.md) pass with recorded evidence.

## Implemented agent runtime update

The bounded six-agent workflow is now implemented. [Runtime contracts and decisions](agent-runtime.md) supersede earlier proposals for this phase; [verification evidence](agent-runtime-verification.md) records executed checks. An additive fourth migration introduces execution leases/fences/budgets, handoffs, inventory evidence, usage reservations and draft metadata while retaining the 22 models and existing tenant constraints. External email delivery remains out of scope.

## Asynchronous execution update

The [implemented five-queue delivery layer](asynchronous-workflows.md) now supersedes earlier queue/recovery proposals. It adds durable dead letters, controlled retry/cancellation, progress SSE, scheduled internal reminders and explicitly enabled local Mailpit capture. Real customer delivery remains unavailable. See [failure recovery demonstration](failure-recovery-demo.md) and [current verification](async-verification.md).
