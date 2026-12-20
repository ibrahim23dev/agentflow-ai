# Security design

Current implementation: [database and password authentication](database-authentication.md) supersedes the original OIDC, model-name and role proposals below where they differ. The implemented roles are OWNER/ADMIN/MANAGER/OPERATOR/VIEWER. Current executed results are recorded separately in [verification](database-auth-verification.md).

Status: proposed controls requiring implementation and verification. No compliance certification or penetration-test result is claimed.

## Trust model and authentication

Primary risks: cross-tenant reads/writes, privilege escalation, forged/stale approvals, malicious customer content, fabricated quote content, exposed secrets/PII, replayed commands, duplicate processing and unbounded provider cost.

Implemented authentication uses email/password verification with Argon2id, short-lived jose JWT access tokens, and database-backed rotating refresh sessions. Access/refresh cookies are HttpOnly and SameSite=Strict; production requires Secure host-only cookies. Session-token digests, rotation/replay family revocation, current-user checks and per-request membership validation are described in the [implemented contract](database-authentication.md). The earlier OIDC proposal is superseded by the user's explicit password-authentication requirement. No custom cryptographic algorithm is used.

Use same-origin ingress or exact credentialed CORS allowlists. Cookie-authenticated unsafe requests, including login/refresh/logout, require a session-bound signed CSRF token and an allowed Origin. Bearer-only requests authenticate explicitly and do not use ambient cookie authority. Do not put credentials in localStorage, URLs or logs.

## Implemented fixed roles

One role per active organization membership. The current layer exposes the following baseline; additional workflow and membership-management permissions require their respective implementation scope.

| Capability                                                    | OWNER | ADMIN | MANAGER | OPERATOR | VIEWER |
| ------------------------------------------------------------- | ----- | ----- | ------- | -------- | ------ |
| Read own-organization products, customer detail and approvals | Yes   | Yes   | Yes     | Yes      | Yes    |
| Create catalog products                                       | Yes   | Yes   | Yes     | No       | No     |
| Approve/reject reviewed quote                                 | Yes   | Yes   | Yes     | No       | No     |
| Access another organization's records without membership      | No    | No    | No      | No       | No     |

Original requesters and quotation authors cannot approve their own content, including after role reassignment. Approval/audit records are immutable; audit metadata records the acting role. No membership/owner-management endpoint or platform impersonation is exposed. Future membership management must prevent last-owner removal and audit role changes. See the integration report for current role, revocation and cross-tenant tests.

Authorization belongs in Nest guards/application services and sensitive worker transitions; UI role checks only improve usability. Workers operate as narrowly scoped system actors, cannot fabricate human decisions, and must verify committed approval references before drafting. Queue possession is not authorization.

## Tenant isolation

```mermaid
flowchart TD
  X[Untrusted route/body/event] --> A[Authenticate session or service source]
  A --> M[Resolve active membership / validated event routing]
  M --> R[Authorize action and resource]
  R --> C[Create immutable tenant context]
  C --> T[Scoped repository + transaction-local tenant setting]
  T --> P[PostgreSQL RLS and composite foreign keys]
  P --> O[Redacted authorized response]
```

Use non-null tenant columns, composite foreign keys and RLS as described in [database](database.md). Fail closed when context is absent. Avoid global Prisma clients in domain consumers; expose scoped unit-of-work interfaces. Application role must not own protected tables or bypass RLS. Migration credentials never reach runtime containers. Cross-tenant dispatcher discovery gets only minimal routing access through a distinct role.

Next server-rendered tenant data uses uncached/private behavior; never mix global cache entries across tenants. Create a server QueryClient per request; client query keys include organization and identity context, and clear on organization switch/logout. Tenant-scoped cache keys do not substitute for permission checks. No shared unfiltered response cache.

## AI and data protection

- Treat request text, extracted values, catalog descriptions and model/tool output as untrusted. Enforce tool allowlists, fixed workflow transitions, strict schemas, tenant checks and deterministic price/policy validation.
- OpenAI API credentials remain server-only. No `NEXT_PUBLIC_` secrets and no SDK browser override. Minimize PII sent to the provider; exclude unrelated historical records, payment data and credentials.
- Set provider storage behavior explicitly where supported (propose `store: false`), but do not claim that this removes all provider retention. Verify current endpoint/account controls and contractual terms before live customer use. [OpenAI data controls](https://developers.openai.com/api/docs/guides/your-data).
- TLS for external/internal network connections as required by deployment; managed encrypted disks/backups and a secret manager. Use established libraries and platform encryption rather than application-designed encryption schemes.
- Redact logs and audit metadata: no cookies, authorization headers, API keys, raw prompts or full customer messages. Evidence access is authenticated and tenant-scoped; debug traces need retention and access controls.
- Plain-text email drafts are escaped in the UI; do not render model HTML. Apply input limits, security headers and a tested Content Security Policy compatible with Next.

Retention, region, customer consent, data export/deletion, sensitive-data classification and provider contractual terms are unresolved release decisions. Do not claim GDPR/SOC 2 or any other compliance from architecture alone.

## Approval integrity and abuse resistance

Bind approval to exact quote revision, validation policy and execution generation. Recheck approver status at decision time. Only one immutable decision can exist per pending request; edits invalidate old approval and prevent stale draft commits. A model cannot write ApprovalDecision. No send functionality is present; adding it requires a separate delivery/idempotency/security design and explicit product scope.

Enforce bounded request sizes, per-session/IP authentication limits, per-organization request and concurrent-run quotas, token/cost reservations and operational concurrency caps. Choose numeric quotas from reviewed business limits and load tests; fail safely when limits cannot be enforced. Do not conflate a Redis outage with authorization success. Persist critical budget guards in PostgreSQL.

## Deployment controls and failure behavior

Containers run as non-root with minimal images, health checks, bounded resources and graceful termination. Keep PostgreSQL/Redis private; bind local development ports to loopback where practical. Do not mount Docker socket into application containers. Pin reviewed image digests; scan dependencies/images and secrets in CI. Separate development/test/production data and credentials.

Authentication/DB failure denies protected operations. Audit-write failure rolls back audited changes. Redis failure queues durable DB intent without losing tenant checks. Invalid events/unknown schema versions are quarantined with restricted diagnostics. Do not log unsafe payloads to explain them. Revoke affected sessions and provider secrets through established operational procedures after exposure.

Acceptance: automated cross-tenant and role matrices pass; malicious nested identifiers fail; revoked sessions/memberships lose access; CSRF and stale approvals are rejected; logs/frontend artifacts contain no secrets; prompt injection cannot broaden tool permissions; critical unresolved security findings block release under a documented exception policy.

## Implemented agent runtime update

The bounded six-agent workflow is now implemented. [Runtime contracts and decisions](agent-runtime.md) supersede earlier proposals for this phase; [verification evidence](agent-runtime-verification.md) records executed checks. An additive fourth migration introduces execution leases/fences/budgets, handoffs, inventory evidence, usage reservations and draft metadata while retaining the 22 models and existing tenant constraints. External email delivery remains out of scope.

## Asynchronous execution update

The [implemented five-queue delivery layer](asynchronous-workflows.md) now supersedes earlier queue/recovery proposals. It adds durable dead letters, controlled retry/cancellation, progress SSE, scheduled internal reminders and explicitly enabled local Mailpit capture. Real customer delivery remains unavailable. See [failure recovery demonstration](failure-recovery-demo.md) and [current verification](async-verification.md).
