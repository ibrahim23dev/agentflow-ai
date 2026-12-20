BEGIN;
-- Prevent moving an item out of an already submitted quote by changing its parent.
CREATE OR REPLACE FUNCTION public.af_quote_item_snapshot() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE q_status public."QuotationStatus"; q_currency text;
BEGIN
 IF TG_OP = 'UPDATE' AND (NEW."quotationId",NEW."organizationId") IS DISTINCT FROM (OLD."quotationId",OLD."organizationId")
 THEN RAISE EXCEPTION 'Quotation item parent is immutable' USING ERRCODE = '23514'; END IF;
 SELECT status,currency INTO q_status,q_currency FROM public."Quotation"
 WHERE id = COALESCE(NEW."quotationId",OLD."quotationId") AND "organizationId" = COALESCE(NEW."organizationId",OLD."organizationId");
 IF q_status IS DISTINCT FROM 'DRAFT' OR (TG_OP <> 'DELETE' AND NEW.currency <> q_currency)
 THEN RAISE EXCEPTION 'Quotation items require a draft with matching currency' USING ERRCODE = '23514'; END IF;
 IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
 RETURN NEW;
END;
$$;
-- Refresh rotation cannot link session chains across accounts or families.
CREATE UNIQUE INDEX "RefreshSession_id_userId_familyId_key" ON public."RefreshSession" (id, "userId", "familyId");
CREATE UNIQUE INDEX "RefreshSession_parentId_userId_familyId_key" ON public."RefreshSession" ("parentId", "userId", "familyId");
ALTER TABLE public."RefreshSession" DROP CONSTRAINT "RefreshSession_parentId_fkey";
ALTER TABLE public."RefreshSession" ADD CONSTRAINT "RefreshSession_parentId_userId_familyId_fkey"
 FOREIGN KEY ("parentId", "userId", "familyId") REFERENCES public."RefreshSession" (id, "userId", "familyId") ON DELETE RESTRICT ON UPDATE CASCADE;
COMMIT;
