-- Selfie guiada: prova de vida e comparação facial (indício calculado no aparelho do signatário). Só colunas novas e opcionais.
ALTER TABLE "signature_identity_checks" ADD COLUMN IF NOT EXISTS "face_liveness" TEXT;
ALTER TABLE "signature_identity_checks" ADD COLUMN IF NOT EXISTS "face_challenges" TEXT;
ALTER TABLE "signature_identity_checks" ADD COLUMN IF NOT EXISTS "face_real_score" INTEGER;
ALTER TABLE "signature_identity_checks" ADD COLUMN IF NOT EXISTS "face_live_score" INTEGER;
ALTER TABLE "signature_identity_checks" ADD COLUMN IF NOT EXISTS "face_match_score" INTEGER;
ALTER TABLE "signature_identity_checks" ADD COLUMN IF NOT EXISTS "face_engine" TEXT;
