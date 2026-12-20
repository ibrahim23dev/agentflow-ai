BEGIN;
-- AlterEnum
ALTER TYPE "ExecutionStatus" ADD VALUE 'NEEDS_INPUT';

-- AlterTable
ALTER TABLE "Product" ADD COLUMN     "availableQuantity" DECIMAL(19,6),
ADD COLUMN     "inventoryUpdatedAt" TIMESTAMPTZ(3);

-- AlterTable
ALTER TABLE "WorkflowRun" ADD COLUMN     "activeDurationMs" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "activeStartedAt" TIMESTAMPTZ(3),
ADD COLUMN     "automationInput" JSONB,
ADD COLUMN     "fencingToken" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "handoffs" JSONB NOT NULL DEFAULT '{}',
ADD COLUMN     "lastError" VARCHAR(100),
ADD COLUMN     "leaseOwner" UUID,
ADD COLUMN     "leaseUntil" TIMESTAMPTZ(3),
ADD COLUMN     "requestHash" CHAR(64),
ADD COLUMN     "runtimeConfig" JSONB,
ADD COLUMN     "stage" VARCHAR(32) NOT NULL DEFAULT 'ORCHESTRATOR',
ADD COLUMN     "tokensReserved" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "tokensUsed" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "toolCallsUsed" INTEGER NOT NULL DEFAULT 0;

-- AlterTable
ALTER TABLE "AIUsage" ADD COLUMN     "reservedTokens" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "usageKnown" BOOLEAN NOT NULL DEFAULT true;


-- Bounded service-only discovery: routing IDs only, current version and active membership.
CREATE FUNCTION public.af_pending_automation_events(batch_size integer)
RETURNS TABLE (id uuid) LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = pg_catalog, public SET app.execution_lookup = 'on' AS $$
 SELECT e.id FROM public."OutboxEvent" e
 JOIN public."WorkflowRun" r ON r.id = e."workflowRunId" AND r."organizationId" = e."organizationId"
 WHERE r."runtimeConfig" IS NOT NULL AND e.type = 'workflow.execute.v1'
 AND r.status IN ('QUEUED','RUNNING') AND e."aggregateVersion" = r.version
 AND e."availableAt" <= now() AND (r."leaseUntil" IS NULL OR r."leaseUntil" <= now())
 AND EXISTS (SELECT 1 FROM public.af_resolve_execution(e.id))
 ORDER BY e."availableAt", e.id LIMIT LEAST(GREATEST(batch_size,1),100);
$$;
REVOKE ALL ON FUNCTION public.af_pending_automation_events(integer) FROM PUBLIC;
DO $$ BEGIN IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname='agentflow_app') THEN
 GRANT EXECUTE ON FUNCTION public.af_pending_automation_events(integer) TO agentflow_app;
END IF; END $$;
ALTER TABLE public."Product" ADD CONSTRAINT product_stock_check CHECK ("availableQuantity" IS NULL OR "availableQuantity" >= 0);
ALTER TABLE public."WorkflowRun" ADD CONSTRAINT workflow_budget_check CHECK (
 "activeDurationMs" >= 0 AND "tokensUsed" >= 0 AND "tokensReserved" >= 0 AND "toolCallsUsed" >= 0 AND "fencingToken" >= 0);
CREATE INDEX automation_lease_recovery ON public."WorkflowRun" (status,"leaseUntil") WHERE "runtimeConfig" IS NOT NULL;

ALTER TABLE public."Message" ADD COLUMN "metadata" JSONB NOT NULL DEFAULT '{}';
-- Usage reservations are durable before a request and reconciled after its response.
DO $$ BEGIN IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname='agentflow_app') THEN
 GRANT UPDATE ON public."AIUsage" TO agentflow_app;
END IF; END $$;

ALTER TABLE public."AgentRun" ADD COLUMN "toolCallsUsed" INTEGER NOT NULL DEFAULT 0;

COMMIT;
