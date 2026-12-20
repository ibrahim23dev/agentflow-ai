# API contracts

Current implementation: [database and password authentication](database-authentication.md) supersedes the original OIDC, model-name and role proposals below where they differ. The implemented roles are OWNER/ADMIN/MANAGER/OPERATOR/VIEWER. Current executed results are recorded separately in [verification](database-auth-verification.md).

Status: target product REST v1 conventions and future endpoint inventory. The live health/authentication/tenant endpoints and exact response shapes are defined in the [implemented contract](database-authentication.md); other endpoints below remain planned. Zod schemas are canonical for implemented inputs, and Swagger reflects the current controllers. Keep runtime validation at every trust boundary.

## Conventions

Base path `/api/v1`. The organization boundary is `/organizations/{organizationId}`. Nest authenticates the server session, loads active membership and applies permissions on every request; an organization ID in a route is only a selector. Browser traffic uses same-origin HttpOnly cookies plus CSRF protection for writes. Public API credentials are deferred; MVP REST consumers use the same authenticated session mechanism.

IDs are UUID strings; timestamps are UTC ISO-8601 strings; money/quantity are decimal strings. Strict objects reject unknown write fields and never accept server-owned organization, role, totals, actor or workflow-state fields. Proposed input limits: subject 200 characters, request text 20,000, SKU 100, product description 5,000, email draft body 20,000 and reason 2,000. JSON body maximum 128 KiB at gateway and API; no binary uploads in MVP. Validate nested limits as well as total body size.

Success envelopes: `{"data": {...}, "meta": {"requestId":"..."}}`; collections add `meta.nextCursor`. Cursor pagination defaults to 25 and caps at 100, ordered by `(createdAt, id)`; cursors bind organization/filter context and do not grant authorization. Never expose internal exception stacks or provider payloads.

Errors use `application/problem+json` with `type`, `title`, `status`, stable `code`, `detail`, `requestId` and optional field `errors` (`path`, `code`, safe message). Statuses: 400 malformed/schema error; 401 unauthenticated; 403 authenticated but operation forbidden; 404 absent or cross-tenant resource; 409 idempotency/state conflict; 412 stale `If-Match`; 413 body too large; 422 valid schema but unprocessable business input; 429 rate limit with `Retry-After`; 503 unavailable dependency before acceptance. Async failures appear in run state, not as a retroactive HTTP error.

Mutable resources return an ETag based on version. Updates and decisions require `If-Match`; missing preconditions return 428. POST commands require `Idempotency-Key` (opaque bounded string, max 128 characters). Scope keys to organization/user/route; store a canonical validated-body hash. Replay same key/body returns original status/resource, different body returns 409. Proposed minimum retention 24 hours; durable uniqueness on business records continues after expiry. Reject reuse against a different target. Retention is an engineering default subject to operational review.

## Endpoint inventory

Paths below are relative to `/api/v1`; `O` means `/organizations/{organizationId}`. All tenant resources are scoped at lookup, including nested IDs.

| Method/path                                         | Permission                     | Request / response                                                                                                                                                             |
| --------------------------------------------------- | ------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| GET `/auth/login`, GET `/auth/callback`             | Public OIDC flow               | State/nonce/PKCE; validated return path. Exact provider pending.                                                                                                               |
| POST `/auth/logout`                                 | Session + CSRF                 | Revoke session; 204.                                                                                                                                                           |
| GET `/me`                                           | Session                        | User and own active organization memberships, 200.                                                                                                                             |
| POST `/organizations`                               | Authenticated                  | `{name}` -> organization and OWNER membership, 201. Proposed bootstrap, rate-limited.                                                                                          |
| GET `O`                                             | Any active membership          | Organization summary, 200.                                                                                                                                                     |
| GET `O/members`                                     | OWNER/ADMIN                    | Paginated memberships, 200.                                                                                                                                                    |
| POST `O/members`                                    | OWNER/ADMIN, role restrictions | `{userId,role}` for an existing identity -> membership, 201. Invitations deferred.                                                                                             |
| PATCH `O/members/{id}`                              | OWNER/ADMIN, role restrictions | `{role?,status?}` + precondition -> membership, 200. Last owner protected.                                                                                                     |
| GET `O/products`, GET `O/products/{id}`             | Any active membership          | Active/filterable catalog, 200.                                                                                                                                                |
| POST `O/products`                                   | OWNER/ADMIN                    | `{sku,name,description?,unit,unitPrice,currency}` -> product, 201.                                                                                                             |
| PATCH `O/products/{id}`                             | OWNER/ADMIN                    | Allowed catalog fields/active + precondition -> versioned product, 200.                                                                                                        |
| GET `O/policies/active`                             | Any active membership          | Current configured policy or explicit unconfigured state, 200.                                                                                                                 |
| POST `O/policies`                                   | OWNER/ADMIN                    | Versioned reviewed policy configuration -> immutable policy version, 201; cannot omit required money/rule settings.                                                            |
| POST `O/sales-requests`                             | OWNER/ADMIN/MEMBER             | Intake below -> request and queued run, 202.                                                                                                                                   |
| GET `O/sales-requests`, GET `O/sales-requests/{id}` | Any active membership          | Request summary/details and run ID, 200.                                                                                                                                       |
| GET `O/leads`, GET `O/leads/{id}`                   | Any active membership          | Tenant lead records and source reference, 200.                                                                                                                                 |
| GET `O/runs/{id}`                                   | Any active membership          | Run status, current artifacts, safe failure detail, allowed actions, 200.                                                                                                      |
| GET `O/runs/{id}/steps`                             | Any active membership          | Redacted step/attempt evidence, schema/prompt/model versions and usage, 200.                                                                                                   |
| POST `O/runs/{id}/retry`                            | OWNER/ADMIN/MEMBER             | `{expectedGeneration}` -> scheduled retry, 202; only retryable failed steps.                                                                                                   |
| POST `O/runs/{id}/corrections`                      | OWNER/ADMIN/MEMBER             | `{expectedGeneration,contact?,requestedItems?}` -> new generation, 202; allowed only in NEEDS_INPUT. Strict fields, original input preserved.                                  |
| GET `O/quotations/{id}`                             | Any active membership          | Current revision, lines, decimal totals, validations, ETag, 200.                                                                                                               |
| POST `O/quotations/{id}/revisions`                  | OWNER/ADMIN/MEMBER             | `{lines:[{productId,quantity}]}` + precondition -> immutable server-priced revision, 201; invalidates prior approval and resumes validation. No arbitrary unit-price override. |
| GET `O/approvals`, GET `O/approvals/{id}`           | Any active membership          | Pending/history and exact reviewed quote snapshot, 200.                                                                                                                        |
| POST `O/approvals/{id}/decision`                    | APPROVER                       | Decision below + precondition -> decision and run ID, 200; approval resumes asynchronously.                                                                                    |
| GET `O/runs/{id}/email-draft`                       | Any active membership          | Ready draft with approved revision reference, 200; 409 DRAFT_NOT_READY otherwise.                                                                                              |
| GET `O/audit-events`                                | OWNER/ADMIN/APPROVER           | Bounded filtered audit history, 200; no raw secrets/prompts.                                                                                                                   |
| GET `/health/live`, GET `/health/ready`             | Infrastructure access          | Minimal status, 200/503; no credentials or topology.                                                                                                                           |

Membership role restrictions and the proposed separation of approval duty are defined in [security](security.md). OIDC and policy configuration schemas are implementation blockers until their choices/semantics are reviewed; this inventory does not invent them.

## Intake example

```http
POST /api/v1/organizations/{organizationId}/sales-requests
Content-Type: application/json
Idempotency-Key: client-generated-key
X-CSRF-Token: session-bound-token

{"subject":"Customer enquiry","text":"Please quote two units of SKU-EXAMPLE.","senderEmail":"customer@example.com"}
```

`subject` and `text` are required; senderEmail is optional, format-validated and untrusted. Example SKU/address are fixtures, not real catalog or business requirements. A missing customer contact can become NEEDS_INPUT according to the reviewed policy.

```json
{
  "data": {
    "requestId": "<uuid>",
    "runId": "<uuid>",
    "state": "QUEUED"
  },
  "meta": { "requestId": "<correlation-uuid>" }
}
```

202 includes `Location: /api/v1/organizations/{organizationId}/runs/{runId}`. A queued request is durable even if Redis is unavailable. Run status includes `generation`, `currentStep`, `updatedAt`, `retryAt`, `failure: {code,retryable,safeMessage}` or null, artifact IDs, and server-derived `allowedActions`. Poll with TanStack Query while nonterminal; proposed 2-second interval with backoff on errors and suspension in hidden tabs. These intervals are UI defaults, not an SLA. SSE is optional.

## Approval contract

```json
{
  "decision": "APPROVE",
  "quoteRevisionId": "<uuid>",
  "expectedGeneration": 1,
  "reason": "Reviewed"
}
```

Decision enum is `APPROVE | REJECT`. Rejection requires a nonempty reason. Use `If-Match` for the approval version, not a client-calculated checksum. Server verifies membership, exact revision, validation policy, generation and pending state in the decision transaction. A duplicate command with the same key replays; a second different command gets 409. State/version changed since review gets 412. Approval returns the immutable decision immediately; draft readiness is read from the run later. No email sending endpoint exists in MVP.

## Internal events

Versioned envelope: `{eventId,eventType,schemaVersion,organizationId,aggregateId,aggregateVersion,occurredAt,correlationId,payload}`. Payload contains IDs, not customer text, secrets or whole artifacts. Proposed types: `sales_request.submitted.v1`, `workflow.step_requested.v1`, `approval.requested.v1`, `approval.decided.v1`, `workflow.completed.v1`, `workflow.failed.v1`. Not every audit event is a queue message. Worker verifies envelope and database references; unsupported versions are quarantined with visible diagnostics, not acknowledged as successful business processing.

Events are at least once and may be delayed/out of order. Aggregate/generation checks prevent stale execution. Persist outbox with state changes; persist completion effects and consumer acknowledgement atomically. Manual retry creates a new attempt, not a second lead or quote. Provider requests are not wrapped in long database transactions.

Acceptance: schema/OpenAPI/client parity, every endpoint's RBAC/tenant matrix, bounded validation, ETag conflicts, idempotent concurrency, durable 202 and safe async failure display must be covered by executable contract/integration tests after implementation.

## Implemented agent runtime update

The bounded six-agent workflow is now implemented. [Runtime contracts and decisions](agent-runtime.md) supersede earlier proposals for this phase; [verification evidence](agent-runtime-verification.md) records executed checks. An additive fourth migration introduces execution leases/fences/budgets, handoffs, inventory evidence, usage reservations and draft metadata while retaining the 22 models and existing tenant constraints. External email delivery remains out of scope.

## Asynchronous execution update

The [implemented five-queue delivery layer](asynchronous-workflows.md) now supersedes earlier queue/recovery proposals. It adds durable dead letters, controlled retry/cancellation, progress SSE, scheduled internal reminders and explicitly enabled local Mailpit capture. Real customer delivery remains unavailable. See [failure recovery demonstration](failure-recovery-demo.md) and [current verification](async-verification.md).
