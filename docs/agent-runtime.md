# Implemented agent runtime

This phase adds an API-driven, bounded sales workflow to the existing modular monolith. API and worker share `packages/domain`; `packages/ai` defines provider contracts, strict Zod schemas, prompts and allowlists. PostgreSQL is authoritative. The web app remains a shell. No mailbox ingestion, attachments parser, arbitrary retrieval/network tools or message delivery is implemented.

## Architecture and agent responsibilities

```mermaid
flowchart LR
  U[Authenticated member] --> API[NestJS automation module]
  API --> DB[(PostgreSQL: run, audit, outbox)]
  DB --> D[Bounded outbox dispatcher]
  D --> Q[BullMQ: event ID only]
  Q --> W[Separate worker / shared runtime]
  W --> DB
  W --> P[AIProvider]
  P --> M[DeterministicMockProvider]
  P --> O[OpenAIProvider: Responses]
  W --> T[Allowlisted trusted tools]
  T --> DB
  H[Authorized human] --> API
```

Specialization bounds each model's authority and makes handoffs inspectable; it costs more calls than a single model and does not imply six independent services. The orchestrator selects the supported path; application code owns its ordering and all transitions. Arbitrary model-selected graphs are deliberately unsupported.

| Agent         | Reason it exists                                                                                                       | Allowed tools                            |
| ------------- | ---------------------------------------------------------------------------------------------------------------------- | ---------------------------------------- |
| Orchestrator  | Classify SALES_REQUEST versus OTHER, select the five downstream stages and publish a concise handoff                   | None                                     |
| Sales         | Extract names/SKUs and positive decimal quantities; resolve products and availability; expose ambiguity                | searchProducts, checkInventory           |
| CRM           | Match the supplied sender, create one internal lead and propose human customer setup if unknown                        | findCustomer, createLead                 |
| Quotation     | Map grounded sales items to a quotation; delegate every monetary calculation                                           | calculateQuotation, createDraftQuotation |
| Verification  | Publish structured INFO/ERROR findings and missing information; request a human decision only after backend validation | requestHumanApproval                     |
| Communication | Choose a supported professional closing and request a draft for the approved quote                                     | draftEmail                               |

Every handoff is strict Zod with a bounded operational decision, evidence IDs and missing-information list. Verification errors remain visible in NEEDS_INPUT. No private model reasoning is requested or persisted. Unknown customers get a proposal and unlinked lead, never automatic customer creation. Model failures cannot grant additional tools.

## State machine and execution

```mermaid
stateDiagram-v2
  [*] --> QUEUED
  QUEUED --> RUNNING: versioned event, lease + fence
  RUNNING --> QUEUED: next bounded agent stage
  RUNNING --> NEEDS_INPUT: missing or inconsistent evidence
  RUNNING --> WAITING_APPROVAL: verified quote + pending decision
  WAITING_APPROVAL --> QUEUED: authorized approval / communication stage
  WAITING_APPROVAL --> REJECTED: authorized rejection
  RUNNING --> COMPLETED: approved unsent draft persisted
  RUNNING --> FAILED: invalid output, policy failure or exhausted limit
  QUEUED --> CANCELLED: authorized cancellation
  RUNNING --> CANCELLED: fence increment
  WAITING_APPROVAL --> CANCELLED: approval invalidated
```

The fixed path is ORCHESTRATOR → SALES → CRM → QUOTATION → VERIFICATION → human approval → COMMUNICATION. Waiting holds neither queue work nor a transaction. NEEDS_INPUT and FAILED have no automatic resume endpoint: correct source data and submit a new request with a new key, or cancel the old run. Do not mutate approved quote snapshots or rewrite historical runs.

Submission, intake message, run, audit and outbox commit together. The dispatcher scans at most 50 eligible current events per poll, publishes stable job IDs and can redeliver completed/failed queue entries when the database still says work is pending. Redis is delivery infrastructure, never the execution ledger. Published timestamps do not suppress recovery. Database current version/status and membership are revalidated for every delivery.

A compare-and-set lease and monotonically increasing fence guard every effect and final result. No transaction spans a provider call. Each tool proposal reserves counters and a RUNNING ToolCall first; business writes, completed result and tool audit commit atomically in a second fenced transaction. Unique per-run lead/quote/approval/draft keys and cached successful tool results prevent duplicated effects. Unknown/failed effects are not blindly replayed. A crash can leave unknown provider usage and a RUNNING attempt until recovery; recovery conservatively charges elapsed active time and fails closed if expired. This favors safety over automatic forward progress. It is not exactly-once inference or billing.

Configured maximum duration is cumulative active execution time, excluding queue and human wait. Provider calls use abort signals and an application deadline; late results cannot commit after timeout/cancellation. Lost actors/memberships fail closed; an authorized remaining manager may cancel an inaccessible actor's run. Shutdown aborts active inference. Queue retries do not multiply provider attempts.

## Provider protocol, limits and prompts

`AIProvider.respond` returns either typed tool proposals or a structured handoff, usage and transient in-memory protocol state. `OpenAIProvider` uses the official pinned OpenAI TypeScript SDK, `responses.parse`, `zodResponsesFunction` and `zodTextFormat`. Strict function parameters, `parallel_tool_calls:false`, bounded output and `store:false` are explicit. The application executes tools and replays `function_call_output` with the matching call ID. Raw response/opaque protocol reasoning items exist only in memory for that turn sequence; they are not logged or stored. Refusal, incomplete/missing output, invalid schemas and missing usage fail safely. Model selection is explicit; no fallback model is silently substituted.

The SDK's automatic retries are disabled. Application retries only transient connection errors, 408/409/429 and selected 5xx responses, with exponential delay, jitter and numeric Retry-After under the same deadline and attempt budget. Refusals, malformed output, unauthorized tools and business failures are terminal. A retry's uncertain usage stays reserved.

Defaults: 32 tool proposals/run, 8/agent, 10 turns/agent, 120 seconds active duration, 250,000 token reservation budget, 1,024 output tokens/call, 3 provider attempts, 200ms retry base and 30,000 serialized input bytes. All are configurable and validated. Every proposal, including cached calls, consumes limits. Pre-call reservations conservatively use serialized UTF-8 prompt/data/history/schema bytes plus overhead/output allowance; reported usage reconciles known calls. This is an engineering guard, not an exact tokenizer or guaranteed bill cap. Unknown/timeout/refusal usage remains marked unknown and reserved; reported excess stops further calls. AIUsage records tokens and accounting currency; monetary costs are not inferred. Organization-wide billing quotas and provider-specific tokenizer/cost tables remain optional future work.

Prompt version 1 is code-managed in `packages/ai/src/prompts.ts`. Configuration publishes six immutable PromptVersion rows and a new Workflow revision; each run pins prompt version, schemas, provider/model, limits and trusted pricing. Bump prompt version for prompt changes; do not edit historical rows. Model/schema/tool semantic changes require compatible versioned deployment or draining old runs. A worker configured for a different provider refuses old-provider execution. Changing model/privacy terms needs separate evaluation; mock success proves application invariants, not live model quality.

## Trusted tools and approval boundary

All tool schemas reject unknown properties and accept no tenant, user, credentials, SQL, code or URL. Tenant context derives from the authenticated member or persisted event resolver, then transaction-local RLS and composite foreign keys enforce boundaries. Approval request is an internal side effect; only a human OWNER/ADMIN/MANAGER other than the initiator may approve through the existing versioned decision endpoint. There are no external side-effect tools.

- Product search returns bounded scoped candidates. Inventory is AVAILABLE/INSUFFICIENT/UNKNOWN from actual stored quantity and timestamp. It is informational, not a reservation or freshness guarantee; if policy requires known inventory, UNKNOWN stops the request.
- Customer lookup is restricted to the original sender email. A frontend-supplied email is still unverified intake data: this phase does not prove mailbox ownership and sends nothing.
- Calculation accepts only Sales-grounded IDs/quantities. Prisma Decimal owns prices, currency matching, explicit rounding and overflow checks. There are no invented tax, discount, shipping or credit policies.
- Draft quotation rechecks product versions/prices and owns immutable line snapshots. Approval request revalidates the exact run quote and deterministic arithmetic. Existing optimistic concurrency and immutable approval/quote constraints remain authoritative.
- `draftEmail` requires actual current APPROVED evidence for the same quotation and verified original customer recipient. Backend rendering owns all financial terms and subject/body. The model chooses only a bounded closing/tone. This sacrifices freeform copy for reliable amounts and permissions. Draft Message metadata includes recipient, subject, quote/approval references and `sent:false`. It cannot send; no email provider exists.

Customer messages, supplied upload/document **text**, retrieved names and tool results are untrusted. Prompts separate them as data; strict schemas, permissions and backend validation enforce security independently. Never insert secrets into prompts. Concise handoffs, validated tool results (including trusted calculation snapshots), response IDs, timings, safe failure codes, prompt references and token usage support auditing. Operational logs omit raw messages and provider exceptions. Stored intake/evidence can contain personal data: restrict tenant access and apply the existing retention policy; automatic PII redaction/legal retention jobs are not implemented by this phase. `store:false` does not itself establish provider zero-data-retention eligibility.

## API and local use

Start with the README's install/migrate/dev commands. Mock mode works with `OPENAI_API_KEY` empty; real mode requires `AI_PROVIDER=openai`, a server-only key and explicit `OPENAI_MODEL` compatible with function calling and structured outputs. Readiness checks database/Redis rather than making billable inference.

All routes use `/api/v1/organizations/:organizationId/automation`; the organization ID is a selector checked against current authenticated membership. Existing cookie/CSRF or bearer rules apply. Bodies reject unknown fields.

1. OWNER/ADMIN POST `/configurations` with an explicitly chosen policy, for example `{"currency":"MYR","roundingScale":2,"roundingMode":"HALF_UP","requireKnownInventory":false}`. These values are an example for fictional seed products, not a universal business policy. Returns `data.id` and workflow version; configuration creates a new immutable workflow revision.
2. OWNER/ADMIN/MANAGER/OPERATOR POST `/requests` with `Idempotency-Key` (1–128 safe alphanumeric/`_.:-` characters), body `{"workflowId":"<configuration id>","text":"Please quote 2 x DEMO-001.","senderEmail":"customer@cedar.example","untrustedContent":[]}`. The mock uses finite fixture grammar such as `2 x DEMO-001`; it is not a natural-language quality simulator. Optional content items are `{kind:"upload"|"document",text:string}`; no binary files or remote URL fetching. Returns 202 `data.runId/status`. Same key+input+actor replays; conflicting input returns 409.
3. Any current member GET `/runs/:id` for safe status, version, handoffs, steps, tool results, approvals and usage. A draft appears only after COMPLETED.
4. A different eligible human reviews the quote and POSTs existing `/api/v1/organizations/:org/approvals/:id/decision` with `If-Match: "<version>"`, Idempotency-Key, and `{"decision":"APPROVE","reason":"Reviewed"}` (or REJECT). Approval resumes only the communication stage via a new outbox event.
5. OWNER/ADMIN/MANAGER POST `/runs/:id/cancel` returns 204, increments the fence and invalidates pending approvals. Terminal completed/rejected runs are not cancellable.

Missing object/tenant authorization is concealed by the existing tenant error contract. Runtime errors expose safe codes such as IDEMPOTENCY_CONFLICT, TOKEN_BUDGET_EXCEEDED and EXECUTION_TIMEOUT, never raw provider/database details. Swagger includes strict request schemas. No frontend workflow editor, catalog mutation UI, customer setup UI or human approval UI is added here.

## Acceptance and optional next steps

Implemented acceptance: one logical request produces at most one internal lead/quote/draft; each reference is tenant-scoped; deterministic Decimal services own amounts; no ready draft without actual current human approval; bounded execution cannot gain arbitrary tools; prompt/usage/decision evidence is queryable; duplicate delivery and late writes are fenced. [Verification evidence](agent-runtime-verification.md) distinguishes mock/integration proof from live API evaluation.

Optional follow-up requires separate scope: freeform email quality evaluations, approved customer/catalog management flows, corrections/resume generations, transactional stock reservations and inventory freshness policy, org-level commercial quotas, automated data-retention jobs, an operations dashboard, attachments ingestion and authenticated external connectors. Email sending additionally needs explicit recipient/content approval, delivery idempotency and provider reconciliation. No unchosen business policy is silently supplied.

Official protocol references: [function calling](https://developers.openai.com/api/docs/guides/function-calling), [structured outputs](https://developers.openai.com/api/docs/guides/structured-outputs), [TypeScript SDK](https://github.com/openai/openai-node). Existing exact SDK and Zod versions were retained; in-memory SDK transport tests validate this repository's request format.

## Asynchronous execution update

The [implemented five-queue delivery layer](asynchronous-workflows.md) now supersedes earlier queue/recovery proposals. It adds durable dead letters, controlled retry/cancellation, progress SSE, scheduled internal reminders and explicitly enabled local Mailpit capture. Real customer delivery remains unavailable. See [failure recovery demonstration](failure-recovery-demo.md) and [current verification](async-verification.md).
