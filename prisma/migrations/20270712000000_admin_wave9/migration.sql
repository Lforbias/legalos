ALTER TABLE "webhook_endpoints" ADD COLUMN "previous_secret_enc" TEXT, ADD COLUMN "previous_secret_until" TIMESTAMPTZ(3);
ALTER TABLE "box_lab_runtimes" ADD COLUMN "agent_version" TEXT;

CREATE TABLE "api_idempotency" (
  "api_key_id" UUID NOT NULL,
  "idem_key" TEXT NOT NULL,
  "request_hash" TEXT NOT NULL,
  "status" INTEGER NOT NULL DEFAULT 0,
  "body" TEXT,
  "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT now(),
  PRIMARY KEY ("api_key_id", "idem_key")
);
CREATE INDEX "api_idempotency_created_at_idx" ON "api_idempotency" ("created_at");

CREATE TABLE "api_limits" (
  "organization_id" UUID PRIMARY KEY REFERENCES "organizations"("id") ON DELETE CASCADE,
  "per_minute" INTEGER NOT NULL
);

CREATE TABLE "admin_settings" (
  "key" TEXT PRIMARY KEY,
  "value" TEXT NOT NULL
);

CREATE TABLE "price_answers" (
  "id" UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  "too_cheap" INTEGER NOT NULL,
  "cheap" INTEGER NOT NULL,
  "expensive" INTEGER NOT NULL,
  "too_expensive" INTEGER NOT NULL,
  "team_size" TEXT NOT NULL,
  "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT now()
);
