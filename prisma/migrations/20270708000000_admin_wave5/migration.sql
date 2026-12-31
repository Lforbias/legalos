CREATE TABLE "admin_saved_views" (
  "name" TEXT PRIMARY KEY,
  "query" TEXT NOT NULL,
  "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT now()
);
ALTER TABLE "change_proposals"
  ADD COLUMN "change_request" TEXT,
  ADD COLUMN "impact" INTEGER,
  ADD COLUMN "effort" INTEGER,
  ADD COLUMN "reviewed_at" TIMESTAMPTZ(3),
  ADD COLUMN "review_note" TEXT;
ALTER TABLE "gift_codes" ADD COLUMN "only_email" TEXT;
