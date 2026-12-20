# Database design

Current implementation: [database and password authentication](database-authentication.md) supersedes the original OIDC, model-name and role proposals below where they differ. The implemented roles are OWNER/ADMIN/MANAGER/OPERATOR/VIEWER. Current executed results are recorded separately in [verification](database-auth-verification.md).

Status: proposed target logical model. Phase 1 configures an empty Prisma application schema, PostgreSQL adapter and restricted local runtime role; no business models or migrations are applied. See [Phase 1 verification](phase-1-verification.md). See [architecture](architecture.md) for release lines and [security](security.md) for authorization.

## Storage and tenancy

PostgreSQL is the source of truth for business records, executions, approvals and audit history. Redis holds BullMQ transport state and transient limits, not durable approvals or unique business effects. Use UUID identifiers, UTC `timestamptz`, explicit statuses and optimistic `version` columns on mutable aggregates. Opaque IDs do not replace authorization.

Every tenant-owned table has non-null `organization_id`. A global UUID primary key is acceptable, but also create `UNIQUE(organization_id, id)` so all relationships between tenant-owned rows can use composite foreign keys. Examples: quote -> lead, quote revision -> quote, run -> request, step -> run, approval -> quote revision, and draft -> approval must carry the organization. A globally valid foreign ID must never connect tenants.

Global exceptions: User, identity mapping and opaque Session. Membership joins a global user to an organization with unique `(organization_id, user_id)`. Organizations are accessed through membership. Sessions bind to a user, not a client-supplied tenant. Service/outbox discovery is a narrowly privileged infrastructure operation; row processing still enters the tenant boundary.

```mermaid
erDiagram
  USER ||--o{ MEMBERSHIP : joins
  ORGANIZATION ||--o{ MEMBERSHIP : contains
  ORGANIZATION ||--o{ SALES_REQUEST : receives
  ORGANIZATION ||--o{ PRODUCT : owns
  SALES_REQUEST ||--o| LEAD : creates
  SALES_REQUEST ||--o{ WORKFLOW_RUN : tracks
  LEAD ||--o{ QUOTATION : receives
  QUOTATION ||--|{ QUOTE_REVISION : versions
  QUOTE_REVISION ||--|{ QUOTE_LINE : contains
  PRODUCT ||--o{ QUOTE_LINE : references
  WORKFLOW_RUN ||--o{ AGENT_STEP : executes
  AGENT_STEP ||--o{ STEP_ATTEMPT : retries
  QUOTE_REVISION ||--o{ VALIDATION_RESULT : checks
  VALIDATION_RESULT ||--o| APPROVAL_REQUEST : gates
  APPROVAL_REQUEST ||--o| APPROVAL_DECISION : resolves
  APPROVAL_DECISION ||--o| EMAIL_DRAFT : authorizes
  WORKFLOW_RUN ||--o{ AUDIT_EVENT : records
  WORKFLOW_RUN ||--o{ OUTBOX_EVENT : schedules
```

Diagram relationships are logical; composite keys and nullable relationships are specified below. `WORKFLOW_RUN` also has current revision/approval references; these are omitted from the diagram for readability.

## Entity dictionary

All tenant entities include `organization_id`, `id`, `created_at`; mutable entities add `updated_at`, `version` where needed.

| Entity            | Important fields and invariants                                                                                                                                                                                                          |
| ----------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Organization      | name, status; no billing/subscription assumptions.                                                                                                                                                                                       |
| User / Identity   | unique provider issuer + subject; display name and contact email. Email alone is not an identity key.                                                                                                                                    |
| Session           | user ID, hashed opaque token, expiry, revoked_at; no plaintext token storage.                                                                                                                                                            |
| Membership        | user ID, role `OWNER/ADMIN/MEMBER/APPROVER/VIEWER`, status; one active role per membership in proposed MVP.                                                                                                                              |
| SalesRequest      | creator, source `MANUAL/API`, original text, subject, optional sender email, submitted_at. Original input immutable. Bounds in API contracts.                                                                                            |
| Lead              | source request, extracted contact fields, requirements JSON validated by versioned schema, correction metadata. Unique organization + source request prevents retries creating extra leads. Do not globally deduplicate people by email. |
| Product           | unique organization + SKU, name, description, active, price amount, currency, unit label, catalog version. Soft-deactivate referenced products. No inventory promise.                                                                    |
| PolicyVersion     | unique organization + version, configuration schema version, validated immutable settings, author, effective time. Cannot become active if required rules/rounding are missing.                                                          |
| Quotation         | lead, current revision, lifecycle status, creator. One quote per request for proposed MVP; enforce through source request uniqueness.                                                                                                    |
| QuoteRevision     | quotation, revision number, currency, policy version, decimal subtotal/total, creator; immutable once submitted for approval. Unique organization + quotation + revision.                                                                |
| QuoteLine         | revision, product ID, SKU/description/unit/price snapshots, quantity, rounded line total; unique revision + line number. Product updates cannot silently change approved snapshots.                                                      |
| WorkflowRun       | request, workflow version, state, current step, current quote revision, next action time, correlation ID. One initial run per request in MVP; retries resume the same run.                                                               |
| AgentStep         | run, step key, generation, status, input/output references, schema/prompt/model versions, completion time, lease owner/until, fencing version. Unique run + step key + generation.                                                       |
| StepAttempt       | step, attempt number, provider response/request IDs if available, token usage, estimated cost with rate-card version, error code, start/end timestamps. Unique step + attempt number. Provider costs may be uncertain after timeouts.    |
| ValidationResult  | run, quote revision, policy version, catalog snapshot/version references, passed flag, structured rule results. Immutable evidence; must pass to request approval.                                                                       |
| ApprovalRequest   | run, validation result, exact quote revision, status `PENDING/APPROVED/REJECTED/INVALIDATED`; optional future expiry is not an MVP requirement. Partial unique index permits one pending approval per run.                               |
| ApprovalDecision  | approval request, actor user/membership role snapshot, outcome, reason, decided_at. Unique approval request; immutable.                                                                                                                  |
| EmailDraft        | run, approved decision/revision, recipient proposal, subject, text body, draft schema/prompt version. Unique approval decision in MVP. Prepared, never sent.                                                                             |
| AuditEvent        | actor type/ID, action, resource references, correlation ID, redacted metadata, occurrence time. Append-only through restricted DB permissions.                                                                                           |
| OutboxEvent       | type, schema version, aggregate ID/version, minimal payload references, available_at, lease_until, publish attempts, published_at; event ID immutable.                                                                                   |
| ProcessedEvent    | organization + event ID + consumer key unique; mark handled in the same transaction as effects. Does not replace step fencing for long-running calls.                                                                                    |
| IdempotencyRecord | user, organization, method/route, key, canonical body hash, response status/body or resource reference, created_at, expires_at. Unique organization + user + method/route + key.                                                         |

JSONB is for versioned structured agent evidence and rule details; enforce schemas at runtime. Do not put searchable identity, money, relationships or primary workflow state only inside JSON. Raw provider payload storage is disabled by default; retain only redacted, bounded evidence as defined by approved retention.

## Monetary correctness

Proposed storage: `numeric(19,4)` for unit prices and rounded totals; `numeric(19,6)` for quantities. Use Prisma Decimal and serialize decimal strings. Never use JavaScript floating point for monetary arithmetic. Require positive quantities, nonnegative prices and totals; reject overflow and quantities beyond supported precision.

Currency uses a three-letter uppercase code with configured supported values, not regex alone. Quote currency must match every line. Rounding precision/mode and line-vs-total rounding must be explicitly configured and tested. These column scales constrain the proposed MVP; confirm support for currencies/units requiring greater precision before freezing migrations. Tax, discounts, shipping and FX are excluded until defined; never present omitted taxes as an approved tax calculation. Snapshot totals must reconcile with lines under the chosen policy.

## Isolation and RLS

Use scoped repository methods requiring a validated TenantContext; never expose unscoped Prisma access to controllers, agents or tools. On each short transaction, set the organization context using transaction-local PostgreSQL configuration with a parameterized query. Set RLS `USING` and `WITH CHECK` policies for reads/writes; absent context fails closed. Force RLS where needed and use a runtime role without owner/superuser/BYPASSRLS rights. Never set session-scoped tenant context on pooled connections.

All queries within a tenant unit of work must use the transaction's Prisma client. Cross-tenant discovery for outbox/recovery uses a separate restricted role that can lease minimal routing records, not access arbitrary business tables. The worker then processes each record under its organization context, reloading and checking event relationships. Migration privileges are separate. Test raw SQL, nested writes, upserts, bulk operations, relation connects and connection reuse.

Membership access needs a separate narrowly scoped identity lookup before tenant context is established. Do not disable RLS across application tables to make login work. Tenant context controls tenant visibility; application RBAC still controls the user's permissions inside that tenant.

## Transactions, indexes and concurrency

- Intake: insert request, run, initial audit, outbox and idempotency response atomically. Uniqueness resolves concurrent duplicate submissions; different payload with same key returns conflict.
- Step claim: compare expected state and lease, increment fencing version, create attempt, commit. Call model outside transaction. Completion conditionally checks lease/fencing/state, then writes artifacts, audit, consumed event and next outbox atomically.
- Approval: lock run/approval, recheck active approver membership, expected revision/version, validation pass and pending state. Insert one decision, update workflow and outbox in one transaction. Concurrent rejection/approval cannot both win.
- Quote edit: create next revision, invalidate pending approval and downstream validation/draft artifacts, update run generation. Do not mutate history. Edits to an already completed draft require a new processing generation and approval before exposing a replacement ready draft.
- Last-owner removal: serialize organization membership changes so two concurrent changes cannot remove all owners.

Indexes begin with organization for common tenant queries: `(organization_id, created_at DESC, id DESC)` on requests/runs/audits; `(organization_id, state, next_action_at)` for recovery; `(organization_id, status, created_at)` for approvals; `(organization_id, sku)` unique on products; `(organization_id, run_id, step_key, generation)` on steps. Dispatcher needs a partial index on unpublished `available_at` plus lease status; pending approval uniqueness and RLS require reviewed SQL migrations where Prisma cannot express them. Add indexes from observed query plans, not every column.

## Lifecycle and recovery

Use reviewed Prisma migrations in source control; never production `db push`. CI creates an empty DB and applies all migrations and separately exercises upgrade fixtures. Migration deploy runs once before compatible services roll out. Expand/contract changes preserve adjacent release compatibility; destructive cleanup waits until old consumers are gone. Roll back app images when schema-compatible; repair schema with forward migrations.

Audit writes are atomic with protected business changes; if audit persistence fails, the change fails. Append-only does not make records tamper-proof against database administrators. Retention, deletion/export requirements and legal holds need product/security approval before production. Deletion should remove or anonymize personal content with an audited process while preserving necessary nonpersonal integrity references; do not promise indefinite retention.

Back up PostgreSQL, use production PITR, and restore to an isolated environment as a release gate. Redis recovery relies on re-enqueuing DB intent; AOF alone is not a workflow recovery strategy. RPO/RTO and backup retention are unresolved targets, not guarantees.

Acceptance: migrations enforce cross-tenant foreign keys, invalid money and duplicate effects; RLS rejects missing/wrong tenant context; simultaneous decisions produce one winner; killed workers recover without duplicate lead/quote/draft; restored DB can rebuild outstanding queue work.

## Implemented agent runtime update

The bounded six-agent workflow is now implemented. [Runtime contracts and decisions](agent-runtime.md) supersede earlier proposals for this phase; [verification evidence](agent-runtime-verification.md) records executed checks. An additive fourth migration introduces execution leases/fences/budgets, handoffs, inventory evidence, usage reservations and draft metadata while retaining the 22 models and existing tenant constraints. External email delivery remains out of scope.

## Asynchronous execution update

The [implemented five-queue delivery layer](asynchronous-workflows.md) now supersedes earlier queue/recovery proposals. It adds durable dead letters, controlled retry/cancellation, progress SSE, scheduled internal reminders and explicitly enabled local Mailpit capture. Real customer delivery remains unavailable. See [failure recovery demonstration](failure-recovery-demo.md) and [current verification](async-verification.md).
