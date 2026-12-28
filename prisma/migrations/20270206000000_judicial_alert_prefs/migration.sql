-- Avisos judiciais: intimação/movimentação nova ao responsável, resumo diário e e-mail.
ALTER TABLE "push_preferences" ADD COLUMN "notice_alerts" BOOLEAN NOT NULL DEFAULT true;
ALTER TABLE "push_preferences" ADD COLUMN "daily_digest" BOOLEAN NOT NULL DEFAULT true;
ALTER TABLE "push_preferences" ADD COLUMN "email_alerts" BOOLEAN NOT NULL DEFAULT true;
