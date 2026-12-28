-- Verificação de identidade opcional na assinatura própria (documento com foto + selfie, OCR de CPF/nome, revisão humana).
ALTER TABLE "signature_requests" ADD COLUMN IF NOT EXISTS "require_identity" BOOLEAN NOT NULL DEFAULT false;

CREATE TABLE IF NOT EXISTS "signature_identity_checks" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "request_id" UUID NOT NULL,
    "signer_id" UUID NOT NULL,
    "attempt" INTEGER NOT NULL DEFAULT 1,
    "ocr_status" TEXT NOT NULL,
    "cpf_read" BOOLEAN NOT NULL DEFAULT false,
    "cpf_match" BOOLEAN NOT NULL DEFAULT false,
    "name_score" INTEGER NOT NULL DEFAULT 0,
    "name_match" BOOLEAN NOT NULL DEFAULT false,
    "ocr_method" TEXT,
    "decision" TEXT NOT NULL DEFAULT 'PENDING',
    "decided_by_id" UUID,
    "decided_at" TIMESTAMPTZ(3),
    "decision_note" TEXT,
    "notice_hash" TEXT NOT NULL,
    "submitted_ip" TEXT,
    "submitted_user_agent" TEXT,
    "retain_until" TIMESTAMPTZ(3) NOT NULL,
    "purged_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "signature_identity_checks_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "signature_identity_checks_signer_id_attempt_key" ON "signature_identity_checks"("signer_id", "attempt");
CREATE INDEX IF NOT EXISTS "signature_identity_checks_organization_id_request_id_idx" ON "signature_identity_checks"("organization_id", "request_id");
CREATE INDEX IF NOT EXISTS "signature_identity_checks_purged_at_retain_until_idx" ON "signature_identity_checks"("purged_at", "retain_until");
DO $$ BEGIN
  ALTER TABLE "signature_identity_checks" ADD CONSTRAINT "signature_identity_checks_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
  ALTER TABLE "signature_identity_checks" ADD CONSTRAINT "signature_identity_checks_request_id_fkey" FOREIGN KEY ("request_id") REFERENCES "signature_requests"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
  ALTER TABLE "signature_identity_checks" ADD CONSTRAINT "signature_identity_checks_signer_id_fkey" FOREIGN KEY ("signer_id") REFERENCES "signature_signers"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

CREATE TABLE IF NOT EXISTS "signature_identity_files" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "check_id" UUID NOT NULL,
    "kind" TEXT NOT NULL,
    "mime_type" TEXT NOT NULL,
    "size_bytes" INTEGER NOT NULL,
    "sha256" TEXT NOT NULL,
    "storage_key" TEXT NOT NULL,
    "purged_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "signature_identity_files_pkey" PRIMARY KEY ("id")
);
CREATE INDEX IF NOT EXISTS "signature_identity_files_organization_id_check_id_idx" ON "signature_identity_files"("organization_id", "check_id");
DO $$ BEGIN
  ALTER TABLE "signature_identity_files" ADD CONSTRAINT "signature_identity_files_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
  ALTER TABLE "signature_identity_files" ADD CONSTRAINT "signature_identity_files_check_id_fkey" FOREIGN KEY ("check_id") REFERENCES "signature_identity_checks"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
