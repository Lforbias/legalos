-- Assinatura LegalOS: selo ICP-Brasil (certificado A1 do escritório, PAdES) e carimbo do tempo (RFC 3161) no PDF final.
CREATE TABLE IF NOT EXISTS "signature_settings" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "seal_certificate_id" UUID,
    "tsa_url" TEXT,
    "tsa_enabled" BOOLEAN NOT NULL DEFAULT false,
    "updated_by_id" UUID,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,
    CONSTRAINT "signature_settings_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "signature_settings_organization_id_key" ON "signature_settings"("organization_id");
DO $$ BEGIN
  ALTER TABLE "signature_settings" ADD CONSTRAINT "signature_settings_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
  ALTER TABLE "signature_settings" ADD CONSTRAINT "signature_settings_seal_certificate_id_fkey" FOREIGN KEY ("seal_certificate_id") REFERENCES "certificates"("id") ON DELETE SET NULL ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

ALTER TABLE "signature_requests" ADD COLUMN IF NOT EXISTS "icp_subject" TEXT;
ALTER TABLE "signature_requests" ADD COLUMN IF NOT EXISTS "icp_issuer" TEXT;
ALTER TABLE "signature_requests" ADD COLUMN IF NOT EXISTS "icp_serial" TEXT;
ALTER TABLE "signature_requests" ADD COLUMN IF NOT EXISTS "timestamped_at" TIMESTAMPTZ(3);
ALTER TABLE "signature_requests" ADD COLUMN IF NOT EXISTS "tsa_host" TEXT;
ALTER TABLE "signature_requests" ADD COLUMN IF NOT EXISTS "icp_note" TEXT;
