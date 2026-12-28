-- A rotina de retomada procura só o que ficou pela metade (poucas linhas).
CREATE INDEX IF NOT EXISTS "whatsapp_messages_ingest_pending_idx" ON "whatsapp_messages" ("created_at") WHERE "ingest_pending" IS NOT NULL;
