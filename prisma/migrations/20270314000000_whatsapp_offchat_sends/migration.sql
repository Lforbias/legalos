-- Envios do sistema que NÃO podem virar conversa no Chat (códigos de assinatura, avisos ao advogado, assistente).
-- Guarda só o identificador da mensagem, para reconhecer o eco da conexão por QR-Code (inclusive depois de reiniciar).
CREATE TABLE "whatsapp_offchat_sends" (
  "wa_message_id" TEXT NOT NULL,
  "organization_id" UUID NOT NULL REFERENCES "organizations"("id") ON DELETE CASCADE,
  "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "whatsapp_offchat_sends_pkey" PRIMARY KEY ("wa_message_id")
);
