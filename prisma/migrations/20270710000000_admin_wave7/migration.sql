ALTER TABLE "ops_alerts" ADD COLUMN "acked_at" TIMESTAMPTZ(3), ADD COLUMN "escalated_at" TIMESTAMPTZ(3);
ALTER TABLE "gift_codes" ADD COLUMN "new_only" BOOLEAN NOT NULL DEFAULT false;
CREATE TABLE "known_issues" (
  "id" UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  "title" TEXT NOT NULL,
  "note" TEXT NOT NULL DEFAULT '',
  "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT now()
);
