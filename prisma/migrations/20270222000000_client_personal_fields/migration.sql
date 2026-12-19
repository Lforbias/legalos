-- Dados pessoais do cliente que entram em procuração e contrato: RG, estado civil, nacionalidade e profissão.
ALTER TABLE "clients" ADD COLUMN IF NOT EXISTS "rg" TEXT;
ALTER TABLE "clients" ADD COLUMN IF NOT EXISTS "marital_status" TEXT;
ALTER TABLE "clients" ADD COLUMN IF NOT EXISTS "nationality" TEXT;
ALTER TABLE "clients" ADD COLUMN IF NOT EXISTS "profession" TEXT;
