# Testing and verification plan

Current implementation: [database and password authentication](database-authentication.md) supersedes the original OIDC, model-name and role proposals below where they differ. The implemented roles are OWNER/ADMIN/MANAGER/OPERATOR/VIEWER. Current executed results are recorded separately in [verification](database-auth-verification.md).

Status: target testing plan with original architecture-review evidence below. Phase 1 infrastructure is now implemented and tested; see [Phase 1 verification](phase-1-verification.md) for executed commands and exact results. Business workflow suites remain planned.

## Strategy

Jest covers domain units, service contracts and backend integration; Playwright covers the browser workflow. Real PostgreSQL and Redis containers validate tenancy, transactions, migrations and queue behavior. Mocked repositories cannot establish RLS or delivery correctness. Mock the Responses adapter by default; opt-in live-provider evaluation uses synthetic fixtures, separate credentials and a capped budget.

Compile backend TypeScript with decorator metadata and native ESM; initially run Jest against compiled tests using its documented ESM support. Prove Nest injection, Prisma 7 generation/adapter, Jest mocking and Node 24 before implementing domain features. Do not assume the Nest generator's default test stack satisfies the explicit Jest requirement. Web unit tests can use Next's supported Jest integration; server-rendering behavior and hydration are verified in Playwright. SDK tests use Node, not jsdom.

## Required suites

| Suite                       | Meaningful assertions                                                                                                                                    | Execution dependency                                        |
| --------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------- |
| Compatibility smoke         | Frozen-lockfile install, strict typecheck, Nest boot/DI, Prisma generate/migrate/query, Next production build, one Jest ESM test, one browser navigation | Resolved exact versions; Docker access; Playwright browsers |
| Domain units                | Decimal precision/rounding boundaries, totals, currency consistency, policy rules, allowed state transitions, role permissions, source-author exclusion  | Reviewed business policies and fixtures                     |
| API contracts               | Zod input/output parity, unknown fields, size caps, pagination, problem errors, auth, preconditions, idempotency replay/conflict                         | API/schema generation                                       |
| DB integration              | Empty/upgrade migration, constraints, RLS default deny, composite tenant FKs, raw SQL/nested write/upsert cases, pooled connection context reset         | Real PostgreSQL runtime role, not owner                     |
| Authorization integration   | Every role x endpoint action; foreign organization paths/IDs; revoked membership/session; cross-tenant cursor/cache                                      | Two organizations, users with all roles                     |
| Workflow integration        | Fixed stage order, wait/resume, invalidation, rejection, correction, bounded retries and budgets                                                         | Worker, real DB/Redis, deterministic model adapter          |
| Concurrency/fault injection | Duplicate enqueue, stale generation, two decisions, worker lease expiry, outbox crash windows and Redis loss                                             | Process-level workers and explicit failure hooks            |
| Browser E2E                 | Login, organization switch, catalog setup, request/progress, approval as second user, draft display, rejection, failure/retry and unauthorized controls  | Next/API/worker, real services, test OIDC issuer            |
| AI evaluation               | Extraction, candidate grounding, ambiguity, refusal/incomplete output, injection and quote-grounded draft checks                                         | Synthetic benchmark; optional separately enabled live model |
| Operational release checks  | Production build/start, graceful shutdown, image/secret scan, migration rollout and isolated DB restore/queue rebuild                                    | Deployable images and staging infrastructure                |

## Acceptance scenarios

1. **Happy path:** member in organization A submits a fixture request; one lead and quote are persisted with exact catalog prices; passing rules create one pending approval. Distinct eligible approver approves that revision; one ready email draft references it. Every stage and decision has redacted audit evidence.
2. **No premature completion:** before approval, draft endpoint returns DRAFT_NOT_READY and UI displays waiting. Rejection produces terminal REJECTED without a ready draft. Business-rule failure cannot create a pending approval.
3. **Isolation:** organization B cannot read/update any A resource by replacing route IDs, nested IDs, cursors, product IDs, tool arguments or event references. Missing tenant context fails closed even on direct runtime DB access. Query caches do not show A after switching to B.
4. **Approval race:** concurrent approve/reject commands yield one committed decision; the loser gets a conflict/precondition failure. Revocation between page load and decision denies the decision. Original submitters/quote authors cannot approve after role reassignment under the proposed policy.
5. **Stale output:** quote revision changes while a worker/model call is active; old fencing version cannot commit. Previous approval becomes invalidated, old draft ceases to be ready, new approval is required.
6. **Idempotency:** concurrent identical POSTs return one durable resource; different body/same key returns 409. Repeated queue delivery after completed-job removal cannot duplicate lead, quote, decision or draft.
7. **Outbox crash:** stop dispatcher after enqueue but before marking published; restart and observe safe redelivery. Stop API after DB commit but before response; same idempotency key retrieves the accepted run.
8. **Worker crash:** kill after step claim, during provider call and before/after commit. Recovery resumes after lease expiry and stale workers cannot overwrite a newer generation. Possible repeated model billing is recorded/estimated rather than hidden.
9. **Dependencies:** Redis outage after submission leaves a durable queued run that resumes after recovery. DB outage before commit returns 503. Provider 429/timeout retries within one total budget; refusal and invalid tools do not loop.
10. **Disaster recovery:** restore PostgreSQL backup in isolation, recreate Redis from empty, reconcile outstanding work and complete fixtures without duplicating completed artifacts. Record measured recovery against targets once targets are agreed.
11. **Input and content safety:** prompt-injection fixtures cannot bypass tools or approval; wrong price/SKU in a model draft is rejected; HTML appears as escaped text; bodies above limits fail before model invocation.
12. **Money and policy:** reviewed precision/rounding fixtures reconcile exactly; missing currency/policy and ambiguous catalog matches enter NEEDS_INPUT. No unsupported tax, discount or stock claim appears in artifacts.

## CI and execution discipline

Proposed pull-request sequence: frozen-lockfile install; formatting/lint; contract generation drift; strict typecheck; Prisma validation/generation; unit suites; DB/API/queue integration; production builds; Playwright Chromium core journey; dependency/image/secret scans where images exist. Run Firefox/WebKit coverage and fault/restore suites before releases and when affected areas change. Quality gates depend on actual requirements; do not invent numeric coverage, latency or AI-accuracy targets.

Use isolated databases and queue prefixes per job; parallel tests must not share mutable workflow fixtures. Reset schema/data explicitly; test production-like role privileges. Supply deterministic model results through a test-only adapter that cannot be enabled in production. Use a dedicated local OIDC issuer or server-side test identity fixture; do not weaken production authentication for E2E. Browser tests wait on visible state or bounded polling, not fixed sleeps. Retries can aid diagnosis but do not turn a flaky result into proof of correctness.

On failure retain redacted logs, Playwright traces/screenshots and schema/seed versions with restricted access and bounded retention. CI must exit nonzero on missing required infrastructure or skipped required suites. Live-model tests are explicitly optional and reported separately from deterministic gates.

Proposed root commands after scaffolding: `pnpm lint`, `pnpm typecheck`, `pnpm test`, `pnpm test:integration`, `pnpm test:e2e`, `pnpm build`. Phase 1 now defines these scripts; see the verification report for implemented suite scope. Their implementation must fail when a required workspace/suite is absent rather than silently skip it.

## Original architecture-review verification ledger

Executed: repository inventory and Git state; local tool versions; operating system/architecture; Docker daemon access probe; official-documentation research. Observed environment limitations are recorded in [architecture](architecture.md).

Not executed: package installation/peer resolution, typecheck, lint, build, Prisma migration, DB/Redis connectivity, unit/integration/E2E tests, security scans, model calls, live-model evaluation or restore drill. Documentation consistency checks do not validate runtime behavior.

Documentation validation executed: all eight requested files are present; local relative links resolve; Markdown code fences are balanced; six Mermaid blocks are present. Diagram rendering was not executed. No application files were created.

## Implemented agent runtime update

The bounded six-agent workflow is now implemented. [Runtime contracts and decisions](agent-runtime.md) supersede earlier proposals for this phase; [verification evidence](agent-runtime-verification.md) records executed checks. An additive fourth migration introduces execution leases/fences/budgets, handoffs, inventory evidence, usage reservations and draft metadata while retaining the 22 models and existing tenant constraints. External email delivery remains out of scope.

## Asynchronous execution update

The [implemented five-queue delivery layer](asynchronous-workflows.md) now supersedes earlier queue/recovery proposals. It adds durable dead letters, controlled retry/cancellation, progress SSE, scheduled internal reminders and explicitly enabled local Mailpit capture. Real customer delivery remains unavailable. See [failure recovery demonstration](failure-recovery-demo.md) and [current verification](async-verification.md).
