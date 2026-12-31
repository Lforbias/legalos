ALTER TABLE "change_proposals" ADD COLUMN "preview_url" TEXT, ADD COLUMN "before_note" TEXT, ADD COLUMN "after_note" TEXT;
ALTER TABLE "box_lab_runtimes" ADD COLUMN "ring" TEXT NOT NULL DEFAULT 'todos', ADD COLUMN "checks" JSONB;
ALTER TABLE "subscriptions" ADD COLUMN "billing_paused_until" DATE, ADD COLUMN "pause_reason" TEXT;

CREATE TABLE "scheduled_prices" (
  "plan_key" TEXT PRIMARY KEY,
  "price_cents" INTEGER NOT NULL,
  "apply_on" DATE NOT NULL,
  "created_by_id" UUID NOT NULL
);
