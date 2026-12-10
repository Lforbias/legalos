-- Assistente do LegalOS no WhatsApp: o advogado conversa com o sistema pelo próprio celular.
ALTER TABLE "rute_settings" ADD COLUMN "whatsapp_agent_enabled" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "push_preferences" ADD COLUMN "whatsapp_agent" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "assistant_conversations" ADD COLUMN "channel" TEXT;

CREATE TABLE "whatsapp_agent_messages" (
  "id" UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  "organization_id" UUID NOT NULL REFERENCES "organizations"("id") ON DELETE CASCADE,
  "user_id" UUID NOT NULL,
  "account_id" UUID NOT NULL,
  "wa_id" TEXT NOT NULL,
  "wa_message_id" TEXT NOT NULL,
  "kind" TEXT NOT NULL DEFAULT 'text',
  "text" TEXT,
  "media_key" TEXT,
  "media_mime" TEXT,
  "status" TEXT NOT NULL DEFAULT 'PENDING',
  "error" TEXT,
  "reply_message_ids" TEXT[] NOT NULL DEFAULT '{}',
  "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT now(),
  "processed_at" TIMESTAMPTZ(3)
);
CREATE UNIQUE INDEX "whatsapp_agent_messages_wa_message_key" ON "whatsapp_agent_messages"("wa_message_id");
CREATE INDEX "whatsapp_agent_messages_status_idx" ON "whatsapp_agent_messages"("status", "created_at");
CREATE INDEX "whatsapp_agent_messages_user_idx" ON "whatsapp_agent_messages"("organization_id", "user_id", "created_at");
CREATE INDEX "whatsapp_agent_messages_replies_idx" ON "whatsapp_agent_messages" USING GIN ("reply_message_ids");

CREATE TABLE "whatsapp_agent_confirms" (
  "id" UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  "organization_id" UUID NOT NULL REFERENCES "organizations"("id") ON DELETE CASCADE,
  "user_id" UUID NOT NULL,
  "proposal_id" UUID NOT NULL UNIQUE,
  "code" TEXT NOT NULL,
  "status" TEXT NOT NULL DEFAULT 'PENDING',
  "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT now(),
  "decided_at" TIMESTAMPTZ(3)
);
CREATE INDEX "whatsapp_agent_confirms_user_idx" ON "whatsapp_agent_confirms"("organization_id", "user_id", "status", "created_at");
