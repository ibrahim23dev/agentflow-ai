# Development roadmap and review plan

Current implementation: [database and password authentication](database-authentication.md) supersedes the original OIDC, model-name and role proposals below where they differ. The implemented roles are OWNER/ADMIN/MANAGER/OPERATOR/VIEWER. Current executed results are recorded separately in [verification](database-auth-verification.md).

Status: proposed sequence for review. Documentation-only work is complete when the eight requested files are present and consistent. The subsequent user instruction authorizes Phase 1 infrastructure only, corresponding to M0 below. M1 identity/tenancy and business modules remain deferred. See [Phase 1 verification](phase-1-verification.md). No completion dates or staffing assumptions are invented.

## Decisions requiring review

| Decision                    | Proposed starting point                                                                                                                    | Needed before                 |
| --------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------- |
| Inbound channel             | Manual UI/authenticated API text; mailbox/webhooks later                                                                                   | Intake UX/contracts           |
| Email scope                 | Prepare escaped plain-text draft only                                                                                                      | Communications implementation |
| Authentication              | OIDC, server session; provider/library not selected                                                                                        | Identity integration          |
| Organization bootstrap      | Authenticated creation; owner adds existing users; invitations later                                                                       | Membership implementation     |
| Approval duty               | Dedicated APPROVER role; submitter/quote authors excluded; all valid quotes require approval                                               | RBAC and approval fixtures    |
| Catalog                     | Organization-owned manually maintained products and authoritative prices                                                                   | Catalog/quote vertical slice  |
| Money and commercial policy | Supported currency/unit precision, rounding, required lead data and applicable rules must be supplied; no invented tax/discount thresholds | Quote/rule acceptance         |
| Corrections                 | Typed corrections in NEEDS_INPUT; quote edits create immutable revisions and invalidate approvals                                          | Workflow edit UI              |
| Model and provider use      | Evaluate an available Responses model; verify feature support, data controls and cost ceiling                                              | Live-provider integration     |
| Production                  | Hosting, region, expected load, availability, RPO/RTO, retention and deletion requirements unresolved                                      | Deployment sizing and release |

These are decision inputs, not a request to approve unbuilt production changes. The architecture is sufficiently concrete to review now; later implementation should not silently convert unresolved policies into defaults.

## Dependency graph

```mermaid
flowchart TD
  R[Review scope and architecture] --> M0[M0 compatibility and workspace]
  M0 --> M1[M1 identity / tenancy / database]
  M1 --> M2[M2 catalog / pricing / policy]
  M1 --> M3[M3 durable workflow foundation]
  M2 --> M4[M4 fixed agents and request-to-quote]
  M3 --> M4
  M4 --> M5[M5 human approval and draft]
  M5 --> M6[M6 end-to-end UX and recovery]
  M6 --> M7[M7 production readiness]
  P[Confirm commercial rules] --> M2
  I[Choose identity provider] --> M1
  L[Choose model and budget] --> M4
  H[Choose hosting and recovery targets] --> M7
```

The graph describes dependency order, not delegation or a staffing plan. Build thin working slices with their tests, rather than all UI followed by all backend.

## M0 — Compatibility and workspace foundation

After implementation is authorized, create pnpm workspaces, strict TS presets, package boundaries, lint/format configuration, environment validation and local Compose. Resolve exact package patches from the reviewed release lines and current official docs; record engines, peers and advisories. Pin `packageManager`, Node runtime, lockfile, generated shadcn dependencies and container digests. Resolve Docker access without changing permissions blindly; native PostgreSQL/Redis installs are unnecessary if containers work.

Prove ESM Nest injection with compiled decorator metadata, Prisma 7 adapter-pg connectivity/migration, Next 16 production build, Jest ESM execution and Playwright navigation. Choose a current stable OpenAI SDK with Responses/Zod 4 support and test parsing using a deterministic transport stub. Confirm Redis 8/BullMQ 5 behavior against real services. Revisit release lines through a documented decision if a gate fails; do not suppress peers or claim compatibility from engine ranges alone.

Exit: fresh frozen-lockfile install, build/typecheck and smoke tests run successfully with actual logs; required scripts exist; no production secrets committed. Compatibility remains provisional until this gate passes.

## M1 — Identity, tenant foundation and database

Implement selected OIDC adapter/session flow, organization bootstrap, memberships, fixed RBAC, tenant-scoped unit of work, RLS/composite constraints, audit writes and initial migrations. Provide two-organization fixtures with distinct submitter/approver identities. Add production-safe config and health endpoints.

Exit: role/tenant endpoint matrix, missing-context RLS, connection reuse, CSRF/session revocation, nested foreign references and concurrent last-owner protection pass. No broad runtime migration/BYPASSRLS credentials.

## M2 — Catalog, quotation arithmetic and policies

Implement scoped product maintenance, validated versioned policy configuration, Decimal arithmetic and immutable quote revisions. Define the exact supported currency/unit and business-rule schemas using reviewed product input. API contracts/client generation begin here or earlier as endpoints are added.

Exit: positive quantities, currency matching, scale/overflow, catalog snapshots, configured rounding and rule rejection have reviewed fixtures and passing tests. Undefined required rules block processing. No assumed taxation, discounts or stock reservation.

## M3 — Durable asynchronous workflow

Implement intake transaction/idempotency, outbox dispatch, BullMQ worker, persisted run/step/attempt state, leases/fencing, retry budgets, event schema validation and recovery scans. Expose safe progress/failure APIs. Start with deterministic stage adapters to test orchestration independently from models.

Exit: durable 202, repeated POST/job deduplication, dispatcher crash windows, killed worker recovery and Redis-loss reconciliation pass against real DB/Redis. Queue payloads contain references only; DB remains authoritative.

## M4 — Specialized agent stages and request-to-quote

Implement bounded Responses adapter and versioned contracts/prompts, lead extraction, catalog matching, deterministic quotation and rule validation. Track provider usage, budget reservations, provenance and safe errors. Adopt a model only after account compatibility, synthetic evaluation and cost/privacy review.

Exit: valid fixture reaches pending approval; missing/ambiguous data reaches NEEDS_INPUT; unknown IDs, hallucinated prices, refusal, incomplete output and injection fixtures fail safely. Deterministic acceptance and any live-model evaluation are reported separately.

## M5 — Human approval and email preparation

Implement approval list/detail, exact revision review, atomic decision/resume, role recheck, self-approval exclusion, stale revision invalidation and post-approval email drafting. Ensure regenerated drafts do not reuse stale approval. No sending endpoint or mail credentials.

Exit: distinct approver completes request-to-draft; rejection blocks completion; concurrent decisions have one winner; edits during waiting/drafting require fresh validation/approval; all artifacts link to immutable approved versions.

## M6 — Complete UI and recovery experience

Build App Router organization selection, catalog/policy administration, request intake, run timeline, lead/quote detail, approval screens and ready-draft view with shadcn/ui/Tailwind. TanStack Query handles polling/mutations with tenant-aware keys and cache clearing. Display queued, waiting, needs-input, retrying and terminal failures clearly. Add bounded correction/retry actions and accessible forms/navigation.

Exit: Playwright core journey and authorization failures pass; switching tenants reveals no cached data; UI never implies an unsent draft was delivered. Required unit/integration/build checks pass with evidence.

## M7 — Operational hardening and release readiness

Choose hosting/region and numeric recovery/load/cost targets. Build minimal non-root images; establish CI/CD, staging, one-shot migrations, secret management, private DB/Redis, TLS, metrics/alerts and controlled rollback. Exercise worker draining, adjacent event-version rollout, DB restore and DB-driven queue reconstruction. Document operational commands and ownership when the deployment platform exists.

Exit: required [testing](testing.md) scenarios pass in staging, measured recovery meets agreed targets, security findings have disposition, alerts are exercised and rollback/restore evidence is available. Production deployment is a separate explicit action after review of concrete artifacts.

## Optional follow-on scope

| Feature                            | Additional dependency / risk                                                                                         |
| ---------------------------------- | -------------------------------------------------------------------------------------------------------------------- |
| Mailbox/webhook intake             | Provider choice, signature/replay validation, deduplication, attachment handling and consent                         |
| Email sending                      | Separate authorization policy, delivery outbox, provider idempotency, delivery/bounce audit, uncertain-send recovery |
| CRM/ERP integrations               | External identity mapping, credential lifecycle, synchronization/conflict rules                                      |
| OCR/attachments                    | Object storage, malware scanning, file limits and content retention                                                  |
| Vector product search              | Demonstrated lexical-retrieval gap, embedding evaluation and tenant-filter enforcement                               |
| Multi-stage approvals/custom roles | Explicit delegation/escalation policy, versioned permissions and migration plan                                      |
| Tax/discount/FX/inventory          | Authoritative data source, commercial/legal rules and deterministic recalculation                                    |
| Workflow builder                   | Versioned graph validation, tool permission model and workflow migration strategy                                    |
| Billing/enterprise features        | Pricing/entitlements, quotas, organization lifecycle and enterprise identity requirements                            |

## Review deliverables and evidence

This review supplies [architecture](architecture.md), [database](database.md), [API contracts](api-contracts.md), [AI agents](ai-agents.md), [security](security.md), [testing](testing.md), this roadmap and root [agent instructions](../AGENTS.md).

Repository/toolchain inspection and official-documentation research were executed. No package installation, application build, service startup or application tests were executed. Docker daemon access is currently blocked in this session. Exact lockfile compatibility, model quality, recovery performance and production readiness remain future gates, not achieved outcomes.

## Implemented agent runtime update

The bounded six-agent workflow is now implemented. [Runtime contracts and decisions](agent-runtime.md) supersede earlier proposals for this phase; [verification evidence](agent-runtime-verification.md) records executed checks. An additive fourth migration introduces execution leases/fences/budgets, handoffs, inventory evidence, usage reservations and draft metadata while retaining the 22 models and existing tenant constraints. External email delivery remains out of scope.

## Asynchronous execution update

The [implemented five-queue delivery layer](asynchronous-workflows.md) now supersedes earlier queue/recovery proposals. It adds durable dead letters, controlled retry/cancellation, progress SSE, scheduled internal reminders and explicitly enabled local Mailpit capture. Real customer delivery remains unavailable. See [failure recovery demonstration](failure-recovery-demo.md) and [current verification](async-verification.md).
