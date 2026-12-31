ALTER TABLE "platform_metrics_settings" ADD COLUMN "maintenance_until" TIMESTAMPTZ(3), ADD COLUMN "access_reviewed_at" TIMESTAMPTZ(3);
CREATE TABLE "ops_runbooks" (
  "key" TEXT PRIMARY KEY,
  "steps" TEXT NOT NULL,
  "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT now()
);
CREATE TABLE "post_votes" (
  "slug" TEXT PRIMARY KEY,
  "yes" INTEGER NOT NULL DEFAULT 0,
  "no" INTEGER NOT NULL DEFAULT 0
);
