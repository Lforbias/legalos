-- "Enviar agora e vincular depois": o documento pode ficar sem cliente e sem processo, desde que tenha quem enviou
-- (só essa pessoa o enxerga até vincular). Não altera nenhuma linha.
ALTER TABLE "documents" DROP CONSTRAINT "documents_has_owner";
ALTER TABLE "documents" ADD CONSTRAINT "documents_has_owner" CHECK ("case_id" IS NOT NULL OR "client_id" IS NOT NULL OR "uploaded_by_id" IS NOT NULL);
