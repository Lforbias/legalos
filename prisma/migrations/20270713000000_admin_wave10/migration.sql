CREATE TABLE "demo_slots" (
  "id" UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  "starts_at" TIMESTAMPTZ(3) NOT NULL UNIQUE,
  "prospect_id" UUID
);

CREATE TABLE "audit_streams" (
  "id" TEXT PRIMARY KEY,
  "url" TEXT NOT NULL,
  "secret_enc" TEXT NOT NULL,
  "sent_at" TIMESTAMPTZ(3) NOT NULL,
  "sent_id" UUID,
  "last_error" TEXT
);
