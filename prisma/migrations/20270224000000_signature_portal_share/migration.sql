-- Assinatura própria no portal do cliente: compartilhar o PDF selado com o portal e avisar o cliente (uma vez) ao concluir.
ALTER TABLE "signature_requests" ADD COLUMN IF NOT EXISTS "share_sealed_with_portal" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "signature_requests" ADD COLUMN IF NOT EXISTS "sealed_notice_at" TIMESTAMPTZ(3);
