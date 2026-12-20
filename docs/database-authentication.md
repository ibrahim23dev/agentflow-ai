# Database and authentication layer

Status: implemented layer. This document supersedes the original OIDC proposal and MEMBER/APPROVER role names. The user explicitly requested email/password authentication and OWNER, ADMIN, MANAGER, OPERATOR and VIEWER. Earlier Phase 1 verification remains a historical record; current results are in [database/auth verification](database-auth-verification.md).

## Data model

All 22 requested models have database-generated UUID primary keys, UTC `createdAt`/`updatedAt`, foreign keys and query indexes. Prisma `@updatedAt` and database triggers maintain update timestamps for both ORM and SQL writes.

| Model          | Scope and invariants                                                                                                                                                                                                                |
| -------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| User           | Global identity; normalized unique email; Argon2id hash; password version; disabled/deleted timestamps. Password hashes never appear in API responses.                                                                              |
| Organization   | Tenant root; unique slug, version and soft-deletion timestamp.                                                                                                                                                                      |
| Membership     | Organization/user unique; exact five-role enum, active flag and version. Tenant membership is checked from PostgreSQL, never from frontend claims.                                                                                  |
| RefreshSession | Global authentication credential state; only token digest persisted; family, expiry, rotation/revocation times. Parent FK binds the same user and family.                                                                           |
| Customer       | Tenant-scoped contact; optional external-reference uniqueness and soft deletion.                                                                                                                                                    |
| Lead           | Tenant-scoped customer FK; status, version and optional tenant-unique idempotency key.                                                                                                                                              |
| Product        | Tenant-unique SKU and optional command key; Decimal unit price, explicit currency, active/soft-delete flags and version.                                                                                                            |
| Quotation      | Immutable submitted financial snapshot; customer/lead/author composite tenant FKs; quote group, revision, version, explicit currency and Decimal totals.                                                                            |
| QuotationItem  | Tenant-safe quotation/product FKs; unique line number; snapshotted SKU, description, Decimal quantity/prices/total and currency. Submitted items cannot be edited or reparented, and a submitted quote cannot be reopened as DRAFT. |
| Conversation   | Tenant-scoped customer/lead links and archive timestamp.                                                                                                                                                                            |
| Message        | Tenant-scoped conversation/author links, role, content, external deduplication reference and redaction timestamp.                                                                                                                   |
| Agent          | Tenant-unique key, active flag and version. This is configuration, not a live agent implementation.                                                                                                                                 |
| AgentRun       | Tenant-safe agent/prompt/workflow-run links, status, correlation ID and idempotency key. Prompt FK also enforces the matching agent.                                                                                                |
| AgentStep      | Unique run/key/attempt; position/status, redacted evidence fields, lease and fencing version.                                                                                                                                       |
| ToolCall       | Tenant-safe step FK; name, bounded-by-handler arguments/results, status, version and idempotency key.                                                                                                                               |
| Workflow       | Tenant-unique key/version; versioned definition and active flag. No workflow engine is added here.                                                                                                                                  |
| WorkflowRun    | Tenant-safe workflow/conversation/initiating membership; state, version, scheduling time, correlation ID and idempotency key.                                                                                                       |
| Approval       | Exact quotation version and workflow run; requester/decider memberships; status, optimistic version, decision key/fingerprint. One pending approval per quote; terminal decisions immutable.                                        |
| AuditLog       | Tenant-scoped append-only evidence; actor membership and role snapshot, resource reference, correlation ID and redacted metadata. Runtime cannot update/delete it.                                                                  |
| AIUsage        | Tenant-safe run links, provider/model identity, token counts, Decimal estimated cost and explicit currency. Seed usage is fictional and zero; no provider call is made.                                                             |
| PromptVersion  | Unique tenant/agent/version; immutable prompt and schema/model metadata.                                                                                                                                                            |
| OutboxEvent    | Tenant-safe run reference, event/schema/aggregate version, unique idempotency key, scheduling/lease/delivery fields. Transactional intent only; no dispatcher is implemented in this layer.                                         |

Financial amounts use `numeric(19,4)`, quantities `numeric(19,6)` and estimated AI cost `numeric(19,8)`. API monetary inputs/outputs are decimal strings. Nonnegative amounts, positive quantities, uppercase three-letter currencies and valid version/attempt counters have SQL checks. Commercial rounding, taxes, discounts and supported-currency business policies remain separate product decisions; no such values are invented here.

Composite `(organizationId, id)` keys and foreign keys enforce tenant consistency even if an application query is wrong. Business relationships use RESTRICT deletion. Organization deletion does not cascade through commercial history. A user-to-session cascade is limited to credential cleanup; memberships still prevent casually deleting historical users.

## Tenant boundary

```mermaid
flowchart TD
  R[HTTP route organization selector] --> J[Verify access JWT and live refresh-session record]
  J --> M[Load current user and membership inside transaction]
  M --> C[Create immutable server-owned tenant context]
  C --> S[Set transaction-local user and organization settings]
  S --> P[Scoped operations plus forced PostgreSQL RLS]
  P --> A[Commit state and audit/outbox atomically]
  E[Internal job contains persisted event ID only] --> L[Narrow database execution lookup]
  L --> M
  T[Tool call ID and server tool allowlist] --> V[Check tool belongs to the resolved workflow run]
  V --> P
```

`TenantDatabase.withTenant` treats the requested organization as a selector. It verifies active membership, user status, organization status and required role before supplying a transaction/context to application services. Settings use `set_config(..., true)` and the same transaction client. No session-scoped tenant settings are used on pooled connections.

All 20 tenant-bearing tables, including Organization and Membership, have ENABLE/FORCE ROW LEVEL SECURITY. Missing or inconsistent context returns no tenant data and rejects writes. Membership discovery is limited to the current user; organization visibility requires membership. The runtime role has neither ownership nor BYPASSRLS and no blanket business DELETE privilege. User and RefreshSession are global identity tables accessed only through the authentication service, not tenant API serialization.

Worker messages cannot provide their own user/organization. `af_resolve_execution(uuid)` is a narrowly granted SECURITY DEFINER function returning only routing IDs from an existing, current, eligible outbox/workflow/membership record. Its fixed search path and owner-checked SELECT-only policies do not permit ordinary runtime sessions to enable broad RLS bypass by setting a variable. The function owner must remain the migration/table owner. Runtime code then rechecks membership, event/run versions and actor relationships in a scoped transaction. Redis is private infrastructure; event IDs are not a public enqueue API.

`withToolExecution` additionally verifies that the tool call and parent agent run belong to that workflow and that its name appears in a server-defined allowlist. Model/tool arguments cannot set tenant context. The worker's `tenant-probe` handler demonstrates this boundary without executing business workflows or AI tools.

## Authentication and cookies

- Login verifies Argon2id (`m=65536`, `t=3`, `p=1`) through the maintained argon2 library. Unknown users still perform password verification against a dummy hash. Error responses do not distinguish absent, disabled or invalid-credential identities.
- Access JWTs use the maintained jose library, an explicit algorithm allowlist, issuer/audience/type and expiry. Default lifetime is 300 seconds, configurable up to 900. Tokens contain user/session/password-version references, not trusted tenant roles.
- Each access request verifies the JWT and a current unexpired, unrevoked, unrotated database session and active user. Logout, refresh rotation and account disablement therefore invalidate old access immediately. This costs a database lookup; it is a deliberate revocation trade-off.
- Refresh tokens are 32 random bytes with a UUID session selector; only SHA-256 digests are stored. Rotation creates a child record in the same family and consumes the parent. Reuse revokes the entire family in a committed transaction before returning 401. Concurrent refresh of one token intentionally triggers family revocation; clients must serialize refresh requests.
- Per-user transaction advisory locks serialize login/rotation/revocation so logout-all cannot miss a concurrently inserted child session. Family expiry is absolute and does not extend indefinitely with rotation; default seven days, configurable up to 30.
- Access and refresh cookies are HttpOnly, SameSite=Strict, host-only and path `/`. Secure cookies and `__Host-` names are required by production configuration. Local HTTP development explicitly opts out of Secure. No domain-wide cookies are set.
- Login also returns the access token for bearer clients; browser clients should use HttpOnly cookies and keep any returned token only in memory. Refresh tokens never appear in JSON. No localStorage strategy or frontend login UI is implemented here.

CSRF uses the maintained `csrf-csrf` signed double-submit implementation. `GET /auth/csrf` supplies a token in JSON and an HttpOnly cookie; unsafe cookie-authenticated requests need that token in `X-CSRF-Token` and an exact allowlisted Origin. Login, refresh and logout are protected, including when the access token expired. Tokens bind to the refresh-session selector after login/rotation, with a bootstrap binding for login. Refresh/login responses supply a replacement CSRF token. Missing/invalid tokens or origins produce 403. Bearer-only protected requests without auth cookies do not rely on ambient browser credentials and bypass the CSRF check; authentication still verifies the bearer token.

The general Redis rate limiter remains enabled. Login has its own configurable per-IP limit (default ten attempts per fifteen minutes), 429 and Retry-After. This is an engineering baseline, not a commercial quota. Reverse-proxy trust must be configured correctly; login rate limiting fails closed if Redis is unavailable.

## Implemented HTTP contract

All paths below use `/api/v1`. Business responses use `{data: ...}`; health behavior is preserved. Existing safe problem responses include correlation IDs. No password/hash/refresh credential is serialized.

| Method and path                                              | Behavior                                                                                                                                            |
| ------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| GET `/auth/csrf`                                             | Bootstrap or renew CSRF token/cookie.                                                                                                               |
| POST `/auth/login`                                           | Strict `{email,password}` validation; cookies, access token, CSRF token and safe user summary; 200/401/403/429.                                     |
| POST `/auth/refresh`                                         | Cookie-only refresh credential and CSRF; rotates session/cookies; 200/401/403.                                                                      |
| POST `/auth/logout`                                          | CSRF-protected idempotent family revocation; clears cookies; works without a live access JWT; 204.                                                  |
| POST `/auth/logout-all`                                      | Authenticated, CSRF for cookie mode; revoke every session of current user; 204.                                                                     |
| GET `/auth/sessions`                                         | Current user's active session IDs and timestamps; no token digests.                                                                                 |
| DELETE `/auth/sessions/:id`                                  | Revoke only a session family owned by current user; 204/404.                                                                                        |
| GET `/me`                                                    | Safe user and current active memberships/roles.                                                                                                     |
| GET `/organizations/:organizationId/products`                | Any active role; at most 100 active products.                                                                                                       |
| GET `/organizations/:organizationId/products/:id`            | Scoped product lookup; foreign IDs return 404.                                                                                                      |
| POST `/organizations/:organizationId/products`               | OWNER/ADMIN/MANAGER; strict decimal-string input and Idempotency-Key; atomic product/audit creation; 201/403/409.                                   |
| GET `/organizations/:organizationId/customers/:id`           | Scoped minimal customer lookup; foreign IDs return 404.                                                                                             |
| GET `/organizations/:organizationId/approvals/:id`           | Scoped immutable quote review with ETag.                                                                                                            |
| POST `/organizations/:organizationId/approvals/:id/decision` | OWNER/ADMIN/MANAGER; strict decision/reason, If-Match and Idempotency-Key; self-approval denied; atomic optimistic decision/quote/run/audit/outbox. |

Roles here are the implemented baseline: all five can read tenant resources; only OWNER/ADMIN/MANAGER can create catalog products or decide approvals. OPERATOR and VIEWER cannot perform those writes. Original requesters/quotation authors cannot approve their own content. Membership/owner management, registration, password recovery/change, MFA and complete business CRUD are not exposed by this layer.

An approval decision binds the exact stored quotation version and pending workflow state. A missing If-Match gives 428; a stale version gives 412. A single conditional update wins concurrent conflicting decisions. Same command key/body replays the committed result, including concurrent retries; key reuse with different inputs gives 409. Product commands use the same uniqueness/fingerprint pattern. Financial changes invalidate the snapshot contract rather than silently reusing an approval.

## Migrations, seed and retention

Migrations are additive and transactional. Use `pnpm db:migrate` (`prisma migrate deploy`); never reset, `db push` or edit applied migrations. The second migration adds item-parent immutability and same-user/family session-parent integrity without recreating data. Existing runtime role `agentflow_app` must be provisioned separately; migrations grant only its required privileges. Migration credentials never belong in application deployments.

Development provisioning is explicit:

```sh
# Configure independent AUTH_JWT_SECRET / CSRF_SECRET and DEMO_PASSWORD in ignored .env.
pnpm install --frozen-lockfile
pnpm infra:up
pnpm db:migrate
ALLOW_DEMO_SEED=true pnpm db:seed
```

Seed refuses production mode and requires a supplied 12–128-character demo password. It creates Cedar Demo Supplies and Maple Demo Trading with five fictional users each (`owner-demo@cedar.example`, `admin-demo@cedar.example`, `manager-demo@cedar.example`, `operator-demo@cedar.example`, `viewer-demo@cedar.example`, and corresponding `maple.example` addresses). All domains and records are fictional. Re-running seed adds missing fixtures and preserves existing rows, roles, passwords and decisions. It does not seed refresh credentials. Namespaced test fixtures are separate from these development accounts.

No scheduled hard deletion is enabled. Customers/products/users/organizations have soft-deletion or disablement controls; conversations can be archived and message content redacted. History and financial relationships use restrictive FKs. Audit logs and prompts cannot be updated/deleted by runtime code. Refresh records expire/revoke logically; retain rotation lineage at least through family expiry so replay detection remains valid, then remove descendants before parents through an approved privileged retention process. Retention periods, legal holds and anonymization requirements need a product/legal decision before automated cleanup is introduced. This is explicit protection against accidental data loss, not a claim of unlimited lawful retention.

## Verification and operational limits

See [database/auth verification](database-auth-verification.md) for executed commands. Authentication tests require a separate existing database named `agentflow_auth_test_*`, explicit runtime/migration URLs and a different target from development. Each run adds a fresh fictional namespace; it never resets or deletes any database or earlier test fixtures. The test migration role is privileged for provisioning; RLS assertions and API/worker execution use the restricted runtime role.

The development Compose database administrator is intentionally local-only. Production needs controlled identity provisioning, backup/restore and deployment procedures, TLS, trusted origins/proxies and suitable credential rotation. This layer does not execute live AI calls, send email, or implement an outbox dispatcher/full workflow engine. Established libraries provide password/token/CSRF cryptography; no custom cryptographic algorithm is introduced.

## Official implementation references

[Prisma transactions](https://www.prisma.io/docs/orm/v7/prisma-client/queries/transactions), [PostgreSQL 17 row security](https://www.postgresql.org/docs/17/ddl-rowsecurity.html), [node-argon2](https://github.com/ranisalt/node-argon2), [jose](https://github.com/panva/jose), [csrf-csrf](https://github.com/Psifi-Solutions/csrf-csrf), [OWASP password storage](https://cheatsheetseries.owasp.org/cheatsheets/Password_Storage_Cheat_Sheet.html), [OWASP CSRF prevention](https://cheatsheetseries.owasp.org/cheatsheets/Cross-Site_Request_Forgery_Prevention_Cheat_Sheet.html).
