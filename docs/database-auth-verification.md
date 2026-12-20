# Database/authentication verification

Executed on 2026-12-20 using Node 24.18.0, pnpm 11.13.0, Prisma 7.10.1, NestJS 12.7.3, PostgreSQL 17 and real Redis from the existing local Compose project. This report describes the database/authentication layer; [Phase 1 results](phase-1-verification.md) remain historical evidence.

## Data preservation

Before changes, a read-only inventory of the existing development database found `_prisma_migrations` only. A separate `agentflow_auth_test_20261220` database was created for security tests. Migrations were first applied and tested there, then applied with `prisma migrate deploy` to development. No reset, `db push`, DROP DATABASE, database deletion or table/data recreation was used.

All three migrations are additive/transactional. The second migration replaces an integrity trigger and tightens session-chain foreign keys; it does not delete data. A third migration closes the submitted-quote reopening path without changing stored records. Applied migration files were not rewritten. The original development database and its migration-history table were preserved. Security tests add a fresh fictional namespace per run and retain previous fixtures, including revoked sessions; they do not reset test data.

Read-only development verification after migration and demo seed found:

- 22 application tables, plus the preserved Prisma migration-history table.
- Two fictional organizations and ten fictional users covering all five roles.
- Three completed migrations.
- 20 tenant-bearing tables with row-level security both enabled and forced.

The ignored `.env` retains its existing database credentials and now contains independent generated development authentication/CSRF secrets and a generated demo password. No real credentials are in `.env.example`; no password/token/secret is printed in seed results. `.env.auth-test` contains only the isolated test target URLs and is ignored by Git.

## Commands and results

| Check                                                                                        | Observed result                                                                                                                                                   |
| -------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `pnpm install --frozen-lockfile`                                                             | Passed with strict peer validation and the existing release-age/build-script policy.                                                                              |
| `pnpm db:validate`                                                                           | Passed for all 22 models and relations.                                                                                                                           |
| `pnpm db:migrate`                                                                            | All three migrations successfully applied to development after isolated testing; no reset.                                                                        |
| `ALLOW_DEMO_SEED=true pnpm db:seed`                                                          | Created Cedar Demo Supplies and Maple Demo Trading, each with five fictional role accounts and related demo records.                                              |
| `prisma migrate diff --from-config-datasource --to-schema prisma/schema.prisma --exit-code`  | No difference detected against the migrated development database. RLS/triggers are additionally checked through runtime tests, not inferred from ORM drift alone. |
| `pnpm typecheck`                                                                             | Passed across all seven workspaces.                                                                                                                               |
| `pnpm build`                                                                                 | Passed for shared packages, API, worker and production Next.js shell.                                                                                             |
| `pnpm test`                                                                                  | One Jest suite; 14 tests passed. Existing infrastructure tests preserved; an additional production-cookie/secret validation check added.                          |
| `pnpm test:auth`                                                                             | 14 real-service security integration groups passed. See scenarios below.                                                                                          |
| `pnpm test:integration`                                                                      | Existing real DB/Redis/API/worker/queue and shutdown regression checks passed.                                                                                    |
| `pnpm test:e2e`                                                                              | One Chromium production web-shell test passed. This does not claim a browser login flow.                                                                          |
| `pnpm format:check`, `git diff --check`, model-inventory and local documentation-link checks | Passed; both local environment files confirmed ignored by Git.                                                                                                    |
| `pnpm lint`                                                                                  | Passed after fixing the new script's explicit TextEncoder import.                                                                                                 |
| `pnpm audit --prod`                                                                          | No known vulnerabilities found in the installed production dependency tree at check time.                                                                         |

## Security integration scenarios

The integration suite starts real compiled API and worker processes against the isolated database and restricted `agentflow_app` runtime role. Only fixture provisioning and explicit simulated administrator changes use migration credentials.

1. Argon2id hash format/parameters, successful password login, short JWT lifetime, safe identity output and seed rerun preserving the original password hash.
2. Unauthenticated access; CSRF-protected login; identical invalid-credential behavior for unknown/wrong users; invalid signature and genuinely expired signed access token rejection.
3. Read/write permissions across OWNER, ADMIN, MANAGER, OPERATOR and VIEWER; current membership required for the selected organization.
4. Cross-tenant product/customer/approval IDs and foreign organization routes return 404; body-supplied organization/role rejected; forged organization headers cannot select another tenant.
5. Cookie mutations reject missing/invalid CSRF tokens and attacker Origin; bearer-only requests authenticate without cookies or Origin.
6. Concurrent product commands with the same key create one product and one audit entry; changed payload/key reuse returns 409.
7. All 20 forced-RLS tables detected; raw runtime queries without context see no tenant rows; inconsistent user/organization context denied; ordinary runtime context cannot turn on the privileged lookup policy; cross-tenant composite FK rejected; transaction rollback and pooled connection reuse preserve isolation.
8. Approval If-Match requirements and stale-version rejection; VIEWER denial; one winning concurrent approve/reject decision; idempotent replay; exactly one audit/outbox entry and one version increment.
9. Self-approval denial; actual submitted quotation-item edits, reopening submitted quotes, and terminal approval/audit edits rejected; concurrent retries of the same approval command return the committed result twice without duplicate effects.
10. Real BullMQ tenant job resolves its context from the persisted event; caller-supplied organization field rejected; foreign tool-call IDs and unregistered tool names never invoke the callback; membership revocation blocks both execution helper and actual worker job.
11. Refresh rotation creates a new credential, invalidates old access immediately, detects replay and commits family revocation; concurrent refresh produces one success and one rejection, with the winning family then revoked as designed.
12. Expired refresh sessions cannot authenticate access tokens or rotate.
13. Session metadata omits token digests; another user's session cannot be revoked; logout and logout-all invalidate sessions; current membership removal/role downgrade and account disablement take effect without waiting for JWT expiry.
14. Actual Redis-backed login brute-force limit returns 429 and Retry-After.

The Jest production-cookie check verifies Secure, HttpOnly, SameSite=Strict, path `/` and `__Host-` cookie names, plus production rejection of insecure-cookie configuration and insufficient secrets. Tests do not claim an actual HTTPS deployment was tested.

## Compatibility and limits

Added stable packages: argon2 0.45.3, jose 6.3.1, csrf-csrf 4.1.0, cookie-parser 1.4.7 and its TypeScript types. Official library/OWASP/PostgreSQL/Prisma guidance informed integration; all actual cryptographic operations use maintained libraries. Existing pinned framework versions and targeted transitive security patches were preserved. Argon2's approved native install script ran successfully on this environment.

Jest still emits its ESM VM-module experimental warning, and the installer still lists the previously documented deprecated transitive packages. A passing audit is a point-in-time result, not a certification.

No production deployment, live OpenAI call, full workflow orchestration, email sending, frontend login screen, penetration test, load test, restore drill or automated retention purge was executed. Registration, password recovery/change, MFA, production user provisioning and membership-management endpoints remain separate scope. Retention is explicitly nondestructive until periods/legal holds and a privileged purge procedure are approved.

## Re-running the security tests

Create a **new, dedicated** database named `agentflow_auth_test_*` once, without replacing an existing database. Configure its runtime and migration URLs as `AUTH_TEST_DATABASE_URL` and `AUTH_TEST_MIGRATION_DATABASE_URL`, optionally in ignored `.env.auth-test`. Both must address the same isolated database, different from development. Then run:

```sh
pnpm test:auth
```

The runner fails rather than skipping missing configuration/services, applies additive migrations, uses a new fixture namespace, terminates its child processes and retains database contents. Existing PostgreSQL/Redis development containers remain running; no API/worker test processes are intentionally left running. The local demo password is available only in the ignored `.env` file; demo identities are listed by the seed command and in the [implementation contract](database-authentication.md).
