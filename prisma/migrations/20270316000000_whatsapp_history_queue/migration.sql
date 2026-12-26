-- Histórico vindo do celular: fila gravada (sobrevive a reinício) e arquivos ainda a baixar. Só acrescenta.
CREATE TABLE "whatsapp_history_queue" (
  "account_id" UUID NOT NULL REFERENCES "whatsapp_accounts"("id") ON DELETE CASCADE,
  "wa_message_id" TEXT NOT NULL,
  "organization_id" UUID NOT NULL,
  "chat" TEXT NOT NULL,
  -- Chegou enquanto a sessão estava fora: entra como mensagem nova.
  "missed" BOOLEAN NOT NULL DEFAULT false,
  "payload_enc" TEXT NOT NULL,
  "sent_at" TIMESTAMPTZ(3) NOT NULL,
  "attempts" INTEGER NOT NULL DEFAULT 0,
  "next_at" TIMESTAMPTZ(3) NOT NULL DEFAULT now(),
  "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT now(),
  PRIMARY KEY ("account_id", "wa_message_id")
);
CREATE INDEX "whatsapp_history_queue_due_idx" ON "whatsapp_history_queue" ("account_id", "missed", "sent_at");

ALTER TABLE "whatsapp_messages"
  ADD COLUMN "media_ref" TEXT,
  ADD COLUMN "media_attempts" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN "media_next_at" TIMESTAMPTZ(3);
CREATE INDEX "whatsapp_messages_media_pending_idx" ON "whatsapp_messages" ("created_at" DESC) WHERE "media_ref" IS NOT NULL;
