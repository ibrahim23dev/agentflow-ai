BEGIN;
ALTER TABLE public."OutboxEvent"
 ADD COLUMN "deliveryStatus" VARCHAR(20) NOT NULL DEFAULT 'PENDING',
 ADD COLUMN "deliveryOwner" UUID,
 ADD COLUMN "deliveryError" VARCHAR(100),
 ADD COLUMN "manualRetries" INTEGER NOT NULL DEFAULT 0,
 ADD COLUMN "sendStartedAt" TIMESTAMPTZ(3),
 ADD COLUMN "sandboxReceipt" VARCHAR(200);
ALTER TABLE public."OutboxEvent" ADD CONSTRAINT delivery_status_check CHECK (
 "deliveryStatus" IN ('PENDING','RUNNING','SENDING','SUCCEEDED','DEAD','CANCELLED') AND "manualRetries" >= 0);
CREATE INDEX delivery_pending ON public."OutboxEvent" ("deliveryStatus","availableAt","leaseUntil");
CREATE FUNCTION public.af_resolve_job(event_id uuid)
RETURNS TABLE ("organizationId" uuid, "userId" uuid, "membershipId" uuid, "workflowRunId" uuid)
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = pg_catalog, public SET app.execution_lookup = 'on' AS $$
 SELECT e."organizationId",m."userId",m.id,r.id FROM public."OutboxEvent" e
 JOIN public."WorkflowRun" r ON r.id=e."workflowRunId" AND r."organizationId"=e."organizationId"
 JOIN public."Membership" m ON m.id=r."initiatedByMembershipId" AND m."organizationId"=r."organizationId"
 JOIN public."User" u ON u.id=m."userId" JOIN public."Organization" o ON o.id=m."organizationId"
 WHERE e.id=event_id AND e.type IN ('workflow.execute.v1','sandbox.email.v1','followup.reminder.v1')
 AND e."schemaVersion"=1 AND e."aggregateId"=r.id AND r."runtimeConfig" IS NOT NULL
 AND m.active AND m.role <> 'VIEWER' AND u."disabledAt" IS NULL AND u."deletedAt" IS NULL AND o."deletedAt" IS NULL;
$$;
CREATE FUNCTION public.af_pending_jobs(batch_size integer)
RETURNS TABLE (id uuid) LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = pg_catalog, public SET app.execution_lookup = 'on' AS $$
 SELECT e.id FROM public."OutboxEvent" e JOIN public."WorkflowRun" r
 ON r.id=e."workflowRunId" AND r."organizationId"=e."organizationId"
 WHERE e."deliveryStatus" IN ('PENDING','RUNNING','SENDING') AND e."availableAt"<=now()
 AND (e."leaseUntil" IS NULL OR e."leaseUntil"<=now())
 AND (e.type<>'workflow.execute.v1' OR (e."aggregateVersion"=r.version AND r.status IN ('QUEUED','RUNNING')))
 AND EXISTS(SELECT 1 FROM public.af_resolve_job(e.id))
 ORDER BY e."availableAt",e.id LIMIT LEAST(GREATEST(batch_size,1),100);
$$;
REVOKE ALL ON FUNCTION public.af_resolve_job(uuid),public.af_pending_jobs(integer) FROM PUBLIC;
DO $$ BEGIN IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='agentflow_app') THEN
 GRANT EXECUTE ON FUNCTION public.af_resolve_job(uuid),public.af_pending_jobs(integer) TO agentflow_app;
END IF; END $$;
COMMIT;
