-- Boleto Itaú com QR Pix (bolecode): configuração na mesma conexão do Pix Itaú e dados do boleto na cobrança.
ALTER TABLE "fee_itau_pix_configs" ADD COLUMN "boleto_enabled" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "fee_itau_pix_configs" ADD COLUMN "beneficiary_id" TEXT;
ALTER TABLE "fee_itau_pix_configs" ADD COLUMN "boleto_wallet" TEXT NOT NULL DEFAULT '109';
ALTER TABLE "fee_itau_pix_configs" ADD COLUMN "boleto_next_number" INTEGER NOT NULL DEFAULT 1;
ALTER TABLE "fee_itau_pix_configs" ADD COLUMN "boleto_fine_pct" DECIMAL(7,4) NOT NULL DEFAULT 2;
ALTER TABLE "fee_itau_pix_configs" ADD COLUMN "boleto_interest_pct" DECIMAL(7,4) NOT NULL DEFAULT 1;
ALTER TABLE "fee_itau_pix_configs" ADD COLUMN "boleto_bolecode_url" TEXT;
ALTER TABLE "fee_itau_pix_configs" ADD COLUMN "boleto_query_url" TEXT;
ALTER TABLE "fee_itau_pix_configs" ADD COLUMN "boleto_cash_url" TEXT;
ALTER TABLE "fee_itau_pix_configs" ADD COLUMN "boleto_tested_at" TIMESTAMPTZ(3);

ALTER TABLE "fee_pix_charges" ADD COLUMN "boleto_our_number" TEXT;
ALTER TABLE "fee_pix_charges" ADD COLUMN "boleto_line" TEXT;
ALTER TABLE "fee_pix_charges" ADD COLUMN "boleto_barcode" TEXT;
ALTER TABLE "fee_pix_charges" ADD COLUMN "boleto_id" TEXT;
CREATE UNIQUE INDEX "fee_pix_charges_org_boleto_number_key" ON "fee_pix_charges" ("organization_id", "boleto_our_number") WHERE "boleto_our_number" IS NOT NULL;
