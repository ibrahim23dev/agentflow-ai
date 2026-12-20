BEGIN;
-- Prioritize live work over historical acknowledgment reconciliation.
CREATE OR REPLACE FUNCTION public.af_pending_jobs(batch_size integer)
RETURNS TABLE (id uuid) LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = pg_catalog, public SET app.execution_lookup = 'on' AS $$
 SELECT e.id FROM public."OutboxEvent" e JOIN public."WorkflowRun" r
 ON r.id=e."workflowRunId" AND r."organizationId"=e."organizationId"
 WHERE e."deliveryStatus" IN ('PENDING','RUNNING','SENDING') AND e."availableAt"<=now()
 AND (e."leaseUntil" IS NULL OR e."leaseUntil"<=now()
      OR (e.type='workflow.execute.v1' AND e."aggregateVersion"<>r.version))
 AND EXISTS(SELECT 1 FROM public.af_resolve_job(e.id))
 ORDER BY CASE WHEN e.type='workflow.execute.v1' AND e."aggregateVersion"<>r.version THEN 1 ELSE 0 END,e."availableAt",e.id LIMIT LEAST(GREATEST(batch_size,1),100);
$$;
COMMIT;
