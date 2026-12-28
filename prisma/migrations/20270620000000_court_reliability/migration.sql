ALTER TABLE "portal_accesses" ADD COLUMN "failure_count" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "portal_accesses" ADD COLUMN "next_attempt_at" TIMESTAMPTZ(3);
ALTER TABLE "portal_accesses" ADD COLUMN "last_notices_at" TIMESTAMPTZ(3);
