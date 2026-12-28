-- Selo contra o golpe do falso advogado: só cria tabelas novas (tudo nasce desligado). Não altera nenhuma linha.
CREATE TABLE "anti_fraud_settings" (
  "organization_id" UUID NOT NULL REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  "verify_enabled" BOOLEAN NOT NULL DEFAULT false,
  "auto_reply" BOOLEAN NOT NULL DEFAULT false,
  "warn_on_charges" BOOLEAN NOT NULL DEFAULT false,
  "warning_text" TEXT,
  "pix_keys" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
  "phones" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
  "updated_by_id" UUID,
  "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "anti_fraud_settings_pkey" PRIMARY KEY ("organization_id")
);
CREATE TABLE "anti_fraud_checks" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "organization_id" UUID NOT NULL REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  "conversation_id" UUID NOT NULL,
  "message_id" UUID NOT NULL,
  "known" BOOLEAN NOT NULL,
  "items" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
  "replied" BOOLEAN NOT NULL DEFAULT false,
  "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "anti_fraud_checks_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "anti_fraud_checks_message_id_key" ON "anti_fraud_checks"("message_id");
CREATE INDEX "anti_fraud_checks_organization_id_created_at_idx" ON "anti_fraud_checks"("organization_id", "created_at" DESC);
CREATE INDEX "anti_fraud_checks_conversation_id_created_at_idx" ON "anti_fraud_checks"("conversation_id", "created_at");
