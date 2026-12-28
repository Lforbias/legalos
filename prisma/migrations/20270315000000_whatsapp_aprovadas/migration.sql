-- Só acrescenta colunas (itens 7 e 8 aprovados em 24/12/2026).
-- Citação, edição, exclusão e reação recebidas. O texto original continua em "body".
ALTER TABLE "whatsapp_messages"
  ADD COLUMN "reply_to_wa_id" TEXT,
  ADD COLUMN "edited_body" TEXT,
  ADD COLUMN "edited_at" TIMESTAMPTZ(3),
  ADD COLUMN "deleted_at" TIMESTAMPTZ(3),
  ADD COLUMN "reactions" JSONB;

-- Hora do último recebimento e queda da conexão, por número.
ALTER TABLE "whatsapp_accounts"
  ADD COLUMN "last_received_at" TIMESTAMPTZ(3),
  ADD COLUMN "down_since" TIMESTAMPTZ(3),
  ADD COLUMN "down_alerted_at" TIMESTAMPTZ(3);

UPDATE "whatsapp_accounts" a SET "last_received_at" = (
  SELECT max(m."created_at") FROM "whatsapp_messages" m
    JOIN "whatsapp_conversations" c ON c."id" = m."conversation_id"
   WHERE c."account_id" = a."id" AND m."direction" = 'IN' AND NOT m."historical"
);

-- Busca no texto das mensagens (item 10): percorre o escritório da mais nova para a mais antiga.
CREATE INDEX "whatsapp_messages_org_created_idx" ON "whatsapp_messages" ("organization_id", "created_at" DESC);
