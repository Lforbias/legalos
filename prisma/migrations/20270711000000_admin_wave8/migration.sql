CREATE TABLE "admin_notes" ("id" UUID PRIMARY KEY DEFAULT gen_random_uuid(), "note_on" DATE NOT NULL, "text" TEXT NOT NULL);
CREATE TABLE "oab_checks" ("user_id" UUID PRIMARY KEY, "checked_at" TIMESTAMPTZ(3) NOT NULL DEFAULT now());
CREATE TABLE "api_calls" (
  "id" UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  "organization_id" UUID NOT NULL,
  "method" TEXT NOT NULL,
  "path" TEXT NOT NULL,
  "status" INTEGER NOT NULL,
  "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT now()
);
CREATE INDEX "api_calls_created_at_idx" ON "api_calls" ("created_at" DESC);
CREATE TABLE "certificate_renewals" ("certificate_id" UUID PRIMARY KEY, "stage" TEXT NOT NULL, "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT now());
CREATE TABLE "editorial_ideas" ("id" UUID PRIMARY KEY DEFAULT gen_random_uuid(), "title" TEXT NOT NULL, "planned_on" DATE NOT NULL);
ALTER TABLE "change_proposals" ADD COLUMN "publish_after" TIMESTAMPTZ(3);
