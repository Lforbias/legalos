ALTER TABLE "platform_admins" ADD COLUMN "role" TEXT NOT NULL DEFAULT 'dono';
ALTER TABLE "box_lab_runtimes" ADD COLUMN "diagnose_requested" BOOLEAN NOT NULL DEFAULT false, ADD COLUMN "diagnostic" JSONB;
CREATE TABLE "onboarding_sends" (
  "organization_id" UUID NOT NULL REFERENCES "organizations"("id") ON DELETE CASCADE,
  "step" TEXT NOT NULL,
  "sent_at" TIMESTAMPTZ(3) NOT NULL DEFAULT now(),
  PRIMARY KEY ("organization_id", "step")
);
CREATE TABLE "tour_views" (
  "user_id" UUID NOT NULL REFERENCES "users"("id") ON DELETE CASCADE,
  "step" INTEGER NOT NULL,
  PRIMARY KEY ("user_id", "step")
);
