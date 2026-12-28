-- Integração com plataforma de assinatura eletrônica (Assina AI): conta por escritório e vínculo do destinatário.
ALTER TABLE "signature_requests" ADD COLUMN "external_recipient_id" TEXT;
CREATE INDEX "signature_requests_provider_external_id_idx" ON "signature_requests"("provider", "external_id");

CREATE TABLE "signature_provider_accounts" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "provider" TEXT NOT NULL DEFAULT 'ASSINA_AI',
    "api_key_enc" TEXT NOT NULL,
    "key_hint" TEXT NOT NULL,
    "webhook_token" TEXT NOT NULL,
    "webhook_secret_enc" TEXT,
    "webhook_id" TEXT,
    "plan_name" TEXT,
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "last_status" TEXT NOT NULL DEFAULT 'OK',
    "last_message" TEXT,
    "last_check_at" TIMESTAMPTZ(3),
    "last_event_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,
    CONSTRAINT "signature_provider_accounts_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "signature_provider_accounts_webhook_token_key" ON "signature_provider_accounts"("webhook_token");
CREATE UNIQUE INDEX "signature_provider_accounts_organization_id_provider_key" ON "signature_provider_accounts"("organization_id", "provider");
ALTER TABLE "signature_provider_accounts" ADD CONSTRAINT "signature_provider_accounts_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;
