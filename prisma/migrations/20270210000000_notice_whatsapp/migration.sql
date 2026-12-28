-- Tratar publicação pelo WhatsApp: o advogado recebe a publicação com a sugestão de prazo e responde OK para criar.
ALTER TABLE "push_preferences" ADD COLUMN "whatsapp_phone" TEXT;
ALTER TABLE "push_preferences" ADD COLUMN "whatsapp_notices" BOOLEAN NOT NULL DEFAULT false;

CREATE TABLE "notice_whatsapp_asks" (
  "id" UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  "organization_id" UUID NOT NULL REFERENCES "organizations"("id") ON DELETE CASCADE,
  "notice_id" UUID NOT NULL,
  "user_id" UUID NOT NULL,
  "wa_id" TEXT NOT NULL,
  "code" TEXT NOT NULL,
  "title" TEXT NOT NULL,
  "kind" TEXT,
  "start_date" DATE,
  "days" INTEGER,
  "count_type" TEXT,
  "due_date" DATE,
  "status" TEXT NOT NULL DEFAULT 'SENT',
  "error" TEXT,
  "wa_message_id" TEXT,
  "reply_message_ids" TEXT[] NOT NULL DEFAULT '{}',
  "deadline_id" UUID,
  "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT now(),
  "answered_at" TIMESTAMPTZ(3)
);
CREATE UNIQUE INDEX "notice_whatsapp_asks_notice_user_key" ON "notice_whatsapp_asks"("notice_id", "user_id");
CREATE INDEX "notice_whatsapp_asks_org_status_idx" ON "notice_whatsapp_asks"("organization_id", "status", "created_at");
CREATE INDEX "notice_whatsapp_asks_wa_message_idx" ON "notice_whatsapp_asks"("wa_message_id");
