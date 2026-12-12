-- Chatbot por conversa ("Chatbot: Sim/Não"): com a chave em Não, nada automático responde este cliente
-- (menu de triagem, respostas por palavra-chave, intenções, reenvio por tempo e mensagem de ausência).
ALTER TABLE "whatsapp_conversations" ADD COLUMN "bot_paused" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "whatsapp_conversations" ADD COLUMN "bot_paused_at" TIMESTAMPTZ(3);
ALTER TABLE "whatsapp_conversations" ADD COLUMN "bot_paused_by_id" UUID;
