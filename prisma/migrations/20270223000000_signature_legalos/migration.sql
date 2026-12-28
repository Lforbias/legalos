-- Assinatura eletrônica própria do LegalOS (provider LEGALOS): colunas no pedido, signatários e trilha de evidências append-only.
ALTER TABLE "signature_requests" ADD COLUMN IF NOT EXISTS "document_id" UUID;
ALTER TABLE "signature_requests" ADD COLUMN IF NOT EXISTS "document_sha256" TEXT;
ALTER TABLE "signature_requests" ADD COLUMN IF NOT EXISTS "sequential" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "signature_requests" ADD COLUMN IF NOT EXISTS "expires_at" TIMESTAMPTZ(3);
ALTER TABLE "signature_requests" ADD COLUMN IF NOT EXISTS "expired_at" TIMESTAMPTZ(3);
ALTER TABLE "signature_requests" ADD COLUMN IF NOT EXISTS "final_document_id" UUID;
ALTER TABLE "signature_requests" ADD COLUMN IF NOT EXISTS "final_sha256" TEXT;
ALTER TABLE "signature_requests" ADD COLUMN IF NOT EXISTS "sealed_at" TIMESTAMPTZ(3);

CREATE TABLE IF NOT EXISTS "signature_signers" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "request_id" UUID NOT NULL,
    "position" INTEGER NOT NULL DEFAULT 1,
    "name" TEXT NOT NULL,
    "email" TEXT,
    "phone" TEXT,
    "cpf" TEXT,
    "channel" TEXT NOT NULL DEFAULT 'EMAIL',
    "status" TEXT NOT NULL DEFAULT 'PENDING',
    "token_hash" TEXT,
    "token_expires_at" TIMESTAMPTZ(3),
    "token_used_at" TIMESTAMPTZ(3),
    "link_sent_at" TIMESTAMPTZ(3),
    "code_salt" TEXT,
    "code_hash" TEXT,
    "code_expires_at" TIMESTAMPTZ(3),
    "code_attempts" INTEGER NOT NULL DEFAULT 0,
    "code_sent_count" INTEGER NOT NULL DEFAULT 0,
    "code_last_sent_at" TIMESTAMPTZ(3),
    "code_verified_at" TIMESTAMPTZ(3),
    "code_verified_hash" TEXT,
    "typed_name" TEXT,
    "consent_text_hash" TEXT,
    "signed_at" TIMESTAMPTZ(3),
    "signed_ip" TEXT,
    "signed_user_agent" TEXT,
    "refused_reason" TEXT,
    "last_opened_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,
    CONSTRAINT "signature_signers_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "signature_signers_token_hash_key" ON "signature_signers"("token_hash");
CREATE UNIQUE INDEX IF NOT EXISTS "signature_signers_request_id_position_key" ON "signature_signers"("request_id", "position");
CREATE INDEX IF NOT EXISTS "signature_signers_organization_id_request_id_idx" ON "signature_signers"("organization_id", "request_id");
DO $$ BEGIN
  ALTER TABLE "signature_signers" ADD CONSTRAINT "signature_signers_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
  ALTER TABLE "signature_signers" ADD CONSTRAINT "signature_signers_request_id_fkey" FOREIGN KEY ("request_id") REFERENCES "signature_requests"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

CREATE TABLE IF NOT EXISTS "signature_events" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "request_id" UUID NOT NULL,
    "signer_id" UUID,
    "type" TEXT NOT NULL,
    "at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "ip" TEXT,
    "user_agent" TEXT,
    "actor_user_id" UUID,
    "data" JSONB,
    "prev_hash" TEXT,
    "hash" TEXT NOT NULL,
    CONSTRAINT "signature_events_pkey" PRIMARY KEY ("id")
);
CREATE INDEX IF NOT EXISTS "signature_events_organization_id_request_id_at_idx" ON "signature_events"("organization_id", "request_id", "at");
DO $$ BEGIN
  ALTER TABLE "signature_events" ADD CONSTRAINT "signature_events_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
  ALTER TABLE "signature_events" ADD CONSTRAINT "signature_events_request_id_fkey" FOREIGN KEY ("request_id") REFERENCES "signature_requests"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
  ALTER TABLE "signature_events" ADD CONSTRAINT "signature_events_signer_id_fkey" FOREIGN KEY ("signer_id") REFERENCES "signature_signers"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

-- Trilha append-only: UPDATE nunca; DELETE só em cascata (exclusão do pedido/escritório), nunca direto.
CREATE OR REPLACE FUNCTION signature_events_append_only() RETURNS trigger AS $$
BEGIN
  IF TG_OP = 'DELETE' AND pg_trigger_depth() > 1 THEN
    RETURN OLD;
  END IF;
  RAISE EXCEPTION 'signature_events é append-only (% negado)', TG_OP;
END;
$$ LANGUAGE plpgsql;
DROP TRIGGER IF EXISTS signature_events_append_only ON "signature_events";
CREATE TRIGGER signature_events_append_only BEFORE UPDATE OR DELETE ON "signature_events" FOR EACH ROW EXECUTE FUNCTION signature_events_append_only();
