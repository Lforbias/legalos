-- Extrato da conta corrente Itaú pela API (account-statement), importado na conciliação bancária.
CREATE TABLE "itau_statement_configs" (
  "id" UUID NOT NULL,
  "organization_id" UUID NOT NULL,
  "client_id_enc" TEXT NOT NULL,
  "client_secret_enc" TEXT NOT NULL,
  "cert_enc" TEXT,
  "key_enc" TEXT,
  "cert_subject" TEXT,
  "cert_not_after" TIMESTAMPTZ(3),
  "use_pix_cert" BOOLEAN NOT NULL DEFAULT false,
  "agency" TEXT NOT NULL,
  "account" TEXT NOT NULL,
  "finance_account_id" UUID NOT NULL,
  "token_url" TEXT,
  "api_url" TEXT,
  "auto_import" BOOLEAN NOT NULL DEFAULT false,
  "last_import_at" TIMESTAMPTZ(3),
  "last_auto_at" TIMESTAMPTZ(3),
  "last_error" TEXT,
  "updated_by_id" UUID,
  "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT now(),
  "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT now(),
  CONSTRAINT "itau_statement_configs_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "itau_statement_configs_organization_id_key" ON "itau_statement_configs" ("organization_id");
ALTER TABLE "itau_statement_configs" ADD CONSTRAINT "itau_statement_configs_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "itau_statement_configs" ADD CONSTRAINT "itau_statement_configs_finance_account_id_fkey" FOREIGN KEY ("finance_account_id") REFERENCES "finance_accounts"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
