-- Mensagem de WhatsApp gravada cujos efeitos não terminaram: o reenvio do webhook retoma (nulo = concluída).
ALTER TABLE "whatsapp_messages" ADD COLUMN "ingest_pending" JSONB;
ALTER TABLE "whatsapp_messages" ADD COLUMN "ingest_claimed_at" TIMESTAMPTZ(3);
