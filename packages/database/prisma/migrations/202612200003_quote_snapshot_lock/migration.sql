BEGIN;
-- A submitted revision cannot be reopened to bypass snapshot immutability.
CREATE OR REPLACE FUNCTION public.af_quote_snapshot() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF OLD.status <> 'DRAFT' AND NEW.status = 'DRAFT'
 THEN RAISE EXCEPTION 'Submitted quotation cannot be reopened; create a new revision' USING ERRCODE = '23514'; END IF;
 IF OLD.status <> 'DRAFT' AND
 (NEW.currency,NEW.subtotal,NEW.total,NEW."customerId",NEW."leadId",NEW."quoteGroupId",NEW.number,NEW.revision,NEW."createdByMembershipId")
 IS DISTINCT FROM
 (OLD.currency,OLD.subtotal,OLD.total,OLD."customerId",OLD."leadId",OLD."quoteGroupId",OLD.number,OLD.revision,OLD."createdByMembershipId")
 THEN RAISE EXCEPTION 'Submitted quotation content is immutable' USING ERRCODE = '23514'; END IF;
 RETURN NEW;
END;
$$;
COMMIT;
