-- Digests and alerts for the whole team (#47).
--
-- NOTE ON STYLE: no semicolons in these comments, and nothing after the last
-- statement. See migration 48 for why the runner makes both matter.
--
-- The digest used to go to the site owner only, and alerts only to the
-- addresses typed into each alert. Both now also go to everyone who can reach
-- the site, and this table is where each person switches either off for
-- themselves on one site.
--
-- Keyed by site and user rather than hung off site_members, because the owner
-- has no membership row and needs the same switches. A row exists only once
-- somebody changes a setting. No row means both are on.
--
-- Both foreign keys cascade. A preference means nothing once its site or its
-- person is gone.
CREATE TABLE IF NOT EXISTS "site_notification_prefs" (
  "site_id" varchar(64) NOT NULL,
  "user_id" integer NOT NULL,
  "digest" boolean NOT NULL DEFAULT true,
  "alerts" boolean NOT NULL DEFAULT true,
  "updated_at" timestamptz NOT NULL DEFAULT NOW(),
  PRIMARY KEY ("site_id", "user_id")
);
ALTER TABLE "site_notification_prefs" DROP CONSTRAINT IF EXISTS "site_notification_prefs_site_id_fk";
ALTER TABLE "site_notification_prefs" ADD CONSTRAINT "site_notification_prefs_site_id_fk" FOREIGN KEY ("site_id") REFERENCES "sites"("id") ON DELETE CASCADE;
ALTER TABLE "site_notification_prefs" DROP CONSTRAINT IF EXISTS "site_notification_prefs_user_id_fk";
ALTER TABLE "site_notification_prefs" ADD CONSTRAINT "site_notification_prefs_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE
