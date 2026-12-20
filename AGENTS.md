# AgentFlow AI repository instructions

## Current phase

The user has authorized the database and authentication layer in addition to Phase 1. Implement the 22 requested models, email/password login with Argon2id, rotating refresh sessions, CSRF, tenant boundaries, migrations, fictional development fixtures and security integration tests. The five roles are OWNER, ADMIN, MANAGER, OPERATOR and VIEWER. This supersedes the earlier OIDC/MEMBER/APPROVER proposal. The user has additionally authorized the bounded six-agent sales workflow, typed tools, provider abstraction, durable execution and deterministic integration tests. The user has additionally authorized five asynchronous workflow queues, controlled recovery, SSE progress and local Mailpit captures. Read [asynchronous workflow contracts](docs/asynchronous-workflows.md). Real email delivery and unrelated product features remain outside scope. Read [the implemented agent runtime](docs/agent-runtime.md) before changing it. Preserve existing code and data: never reset or delete an existing database without explicit user approval.

Read the applicable documents before changes:

- [Implemented database/authentication contract](docs/database-authentication.md)
- [Architecture and dependency evidence](docs/architecture.md)
- [Database and tenant constraints](docs/database.md)
- [API contracts](docs/api-contracts.md)
- [AI agents](docs/ai-agents.md)
- [Security and roles](docs/security.md)
- [Testing and current evidence](docs/testing.md)
- [Development roadmap and open decisions](docs/development-roadmap.md)

## Intended structure and stack

Use pnpm workspaces, Next.js App Router, NestJS modular monolith with separate worker, strict TypeScript, PostgreSQL/Prisma, Redis/BullMQ, OpenAI Responses API, Tailwind/shadcn/ui, TanStack Query, Zod, Docker Compose, Jest and Playwright. Proposed directories are `apps/{web,api,worker}` and `packages/{domain,database,contracts,ai,config}`. Phase 1 creates the three applications and four requested shared packages; `packages/domain` now contains the shared automation runtime and trusted tool services.

Check current official documentation, engines, peers and advisories before installing. The architecture lists proposed release lines, not tested packages. Pin exact versions, runtime, package manager, lockfile and image digests. Avoid prereleases, floating latest, forced peer overrides and assuming scaffold defaults match the required stack. Keep Prisma CLI/client/adapter versions aligned. Prove Node/Nest/Prisma ESM/Jest compatibility first.

## Non-negotiable implementation invariants

- Every tenant operation receives validated server-owned organization context and action authorization. Tenant IDs in input are selectors, never permissions.
- Tenant tables carry organization IDs, composite tenant-safe relationships and reviewed RLS policies. Runtime DB users cannot bypass RLS; tenant context is transaction-local.
- Keep domain logic behind module application interfaces. API and worker share business services; Next and model tools cannot write directly to database tables.
- PostgreSQL owns execution state. Commit changes, audit and outbox atomically; delivery is at least once. Guard effects with DB uniqueness/state/version checks, leases and fencing. Never keep a DB transaction open across provider calls.
- Preserve immutable quote revisions, validation evidence and human decisions. Only authorized humans approve. Exact approved content/generation must match the draft; edits invalidate downstream approval.
- Money uses Decimal and decimal-string contracts. Never use binary floating point or invented prices, tax/discount rules, currency defaults or approval thresholds.
- Agents use versioned bounded schemas and allowlisted tenant-scoped tools. Deterministic services own arithmetic, permissions and workflow transitions. Never store hidden chain-of-thought.
- Secrets stay server-side; queues/logs contain minimal references and redacted evidence. Customer/model content is untrusted. No arbitrary SQL, shell or network tools for models.
- MVP prepares an email draft; explicitly enabled Mailpit capture is sandbox-only with a fixed sink recipient. Real delivery, mailbox ingestion and optional features require explicit added scope.
- New prompts/models, business rules, schema migrations and public contracts require appropriate versioning and relevant tests. Update documents when an accepted architectural choice changes.

## Working and verification

Inspect repository state and any existing user changes before editing; do not overwrite unrelated work. Use targeted searches and edits. Do not commit, push, send communications or deploy unless authorized. Use reviewed forward migrations and expand/contract rollout; never production `db push`.

After scaffolding, establish root scripts `pnpm lint`, `pnpm typecheck`, `pnpm test`, `pnpm test:integration`, `pnpm test:e2e`, `pnpm build`. These commands are defined at the root. Run checks appropriate to each change and required CI gates; do not describe a planned command as an executed result. Integration tests need real PostgreSQL/Redis and the runtime DB role; mock-only tests do not prove isolation or recovery. Live OpenAI tests are opt-in, budgeted and use synthetic data.

Report concrete changes, actual commands/results and blockers. Never claim tests passed when unexecuted, silently skip required suites, fabricate business requirements or describe proposed compatibility as verified. Ask for missing business decisions only when they block dependent implementation; continue independent authorized work.
