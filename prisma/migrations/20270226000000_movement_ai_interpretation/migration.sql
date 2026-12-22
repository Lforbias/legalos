-- Interpretação por IA de uma movimentação (cache sob demanda, para não pagar duas vezes).
ALTER TABLE "case_events" ADD COLUMN "ai_interpretation" JSONB;
