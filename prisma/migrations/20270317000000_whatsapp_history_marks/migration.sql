-- Linha completa: de qual processo é cada dia de conversa ou ligação do WhatsApp, marcado à mão. Só acrescenta.
CREATE TABLE "whatsapp_history_marks" (
  "organization_id" UUID NOT NULL REFERENCES "organizations"("id") ON DELETE CASCADE,
  "conversation_id" UUID NOT NULL REFERENCES "whatsapp_conversations"("id") ON DELETE CASCADE,
  -- "day:AAAA-MM-DD" (mensagens do dia) ou "call:<id da mensagem>" (uma ligação)
  "ref_key" TEXT NOT NULL,
  "case_id" UUID NOT NULL REFERENCES "cases"("id") ON DELETE CASCADE,
  "marked_by_id" UUID,
  "marked_at" TIMESTAMPTZ(3) NOT NULL DEFAULT now(),
  PRIMARY KEY ("conversation_id", "ref_key", "case_id")
);
CREATE INDEX "whatsapp_history_marks_case_idx" ON "whatsapp_history_marks" ("organization_id", "case_id");
