CREATE TABLE "app_error_issues" (
  "fingerprint" TEXT PRIMARY KEY,
  "source" TEXT NOT NULL,
  "message" TEXT NOT NULL,
  "status" TEXT NOT NULL DEFAULT 'OPEN',
  "owner_name" TEXT,
  "resolved_at" TIMESTAMPTZ(3),
  "reopened_at" TIMESTAMPTZ(3),
  "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT now()
);
ALTER TABLE "change_proposals" ADD COLUMN "rollback_plan" TEXT;
