-- Pix Itaú: prazo para pagar o Pix imediato (cob), definido pelo escritório. Padrão: 7 dias.
ALTER TABLE "fee_itau_pix_configs" ADD COLUMN "cob_expiration_s" INTEGER NOT NULL DEFAULT 604800;
