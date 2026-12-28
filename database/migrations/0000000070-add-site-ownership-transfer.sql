-- Handing a site to another person (#48).
--
-- NOTE ON STYLE: no semicolons in these comments, and nothing after the last
-- statement. See migration 48 for why the runner makes both matter.
--
-- pending_owner_id and transfer_requested_at
--
-- A handover is offered by the owner and accepted by the person it is offered
-- to. Until they accept, the offer sits on the site row. NULL means nothing is
-- pending, so this changes nothing for any existing site. Deleting the person
-- an offer is addressed to drops the offer with them.
--
-- sites_owner_id_fk
--
-- site_members cascades when a user is deleted and sites.owner_id did not, so
-- deleting an owner left the site pointing at a user who no longer exists. That
-- site then resolved to Free and nobody could run it. ON DELETE RESTRICT refuses
-- the delete instead, which is what the owner should be asked to sort out first
-- by handing the site on or deleting it.
--
-- NOT VALID because a site may already point at a deleted user, and validating
-- would fail this migration on it. The constraint still checks every insert,
-- update and delete from now on. A site that is already ownerless is left for
-- the operator, who can attach it with scripts/account.ts --attach.
ALTER TABLE "sites" ADD COLUMN IF NOT EXISTS "pending_owner_id" integer;
ALTER TABLE "sites" ADD COLUMN IF NOT EXISTS "transfer_requested_at" timestamptz;
ALTER TABLE "sites" DROP CONSTRAINT IF EXISTS "sites_pending_owner_id_fk";
ALTER TABLE "sites" ADD CONSTRAINT "sites_pending_owner_id_fk" FOREIGN KEY ("pending_owner_id") REFERENCES "users"("id") ON DELETE SET NULL;
ALTER TABLE "sites" DROP CONSTRAINT IF EXISTS "sites_owner_id_fk";
ALTER TABLE "sites" ADD CONSTRAINT "sites_owner_id_fk" FOREIGN KEY ("owner_id") REFERENCES "users"("id") ON DELETE RESTRICT NOT VALID
