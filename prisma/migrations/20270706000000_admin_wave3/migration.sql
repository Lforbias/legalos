ALTER TABLE "organizations" ADD COLUMN "admin_tags" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[];
ALTER TABLE "change_proposals" ADD COLUMN "snoozed_until" TIMESTAMPTZ(3);
CREATE TABLE "blocked_emails" (
  "value" TEXT PRIMARY KEY,
  "reason" TEXT,
  "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT now()
);
CREATE TABLE "canned_replies" (
  "id" UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  "title" TEXT NOT NULL,
  "body" TEXT NOT NULL,
  "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT now()
);
