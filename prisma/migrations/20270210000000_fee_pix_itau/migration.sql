-- Cobrança Pix de honorários pela API Pix do Itaú (padrão Bacen), conta DO ESCRITÓRIO. Nasce desligada.
-- Credenciais (client_id, client_secret, certificado .crt e chave .key) ficam cifradas com a chave do cofre (CERT_ENCRYPTION_KEY).
CREATE TABLE "fee_itau_pix_configs" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "organization_id" UUID NOT NULL REFERENCES "organizations"("id") ON DELETE CASCADE,
  "client_id_enc" TEXT NOT NULL,
  "client_secret_enc" TEXT NOT NULL,
  "cert_enc" TEXT,
  "key_enc" TEXT,
  "cert_subject" TEXT,
  "cert_not_after" TIMESTAMPTZ(3),
  "pix_key" TEXT NOT NULL,
  "sandbox" BOOLEAN NOT NULL DEFAULT true,
  "enabled" BOOLEAN NOT NULL DEFAULT false,
  "account_id" UUID,
  "token_url" TEXT,
  "api_url" TEXT,
  "webhook_token" TEXT NOT NULL,
  "webhook_registered_at" TIMESTAMPTZ(3),
  "webhook_last_at" TIMESTAMPTZ(3),
  "updated_by_id" UUID,
  "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT now(),
  "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT now(),
  CONSTRAINT "fee_itau_pix_configs_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "fee_itau_pix_configs_organization_id_key" ON "fee_itau_pix_configs"("organization_id");

CREATE TABLE "fee_pix_charges" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "organization_id" UUID NOT NULL REFERENCES "organizations"("id") ON DELETE CASCADE,
  "entry_id" UUID NOT NULL REFERENCES "finance_entries"("id") ON DELETE CASCADE,
  "client_id" UUID NOT NULL,
  "txid" TEXT NOT NULL,
  "kind" TEXT NOT NULL,
  "value" DECIMAL(14,2) NOT NULL,
  "due_date" DATE,
  "expires_at" TIMESTAMPTZ(3),
  "status" TEXT NOT NULL DEFAULT 'PENDING',
  "pix_copia_e_cola" TEXT NOT NULL,
  "location" TEXT,
  "paid_value" DECIMAL(14,2),
  "paid_at" TIMESTAMPTZ(3),
  "last_checked_at" TIMESTAMPTZ(3),
  "created_by_id" UUID,
  "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT now(),
  "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT now(),
  CONSTRAINT "fee_pix_charges_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "fee_pix_charges_txid_key" ON "fee_pix_charges"("txid");
CREATE INDEX "fee_pix_charges_org_entry_idx" ON "fee_pix_charges"("organization_id", "entry_id");
CREATE INDEX "fee_pix_charges_org_status_idx" ON "fee_pix_charges"("organization_id", "status");

-- Cada Pix recebido (endToEndId) dá UMA baixa só: o índice único é a trava de idempotência entre webhook e conferência.
CREATE TABLE "fee_pix_receipts" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "organization_id" UUID NOT NULL REFERENCES "organizations"("id") ON DELETE CASCADE,
  "charge_id" UUID NOT NULL REFERENCES "fee_pix_charges"("id") ON DELETE CASCADE,
  "e2e_id" TEXT NOT NULL,
  "value" DECIMAL(14,2) NOT NULL,
  "paid_at" TIMESTAMPTZ(3) NOT NULL,
  "payment_id" UUID,
  "source" TEXT NOT NULL,
  "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT now(),
  CONSTRAINT "fee_pix_receipts_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "fee_pix_receipts_e2e_id_key" ON "fee_pix_receipts"("e2e_id");
CREATE INDEX "fee_pix_receipts_charge_idx" ON "fee_pix_receipts"("charge_id");
