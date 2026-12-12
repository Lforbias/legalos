-- DataJud: a chave é a pública do CNJ, a mesma para todos. A consulta passa a vir ligada em todos os escritórios
-- e as chaves antigas cadastradas por escritório deixam de ser usadas (são apagadas para não confundir).
ALTER TABLE "organizations" ALTER COLUMN "datajud_enabled" SET DEFAULT true;
UPDATE "organizations" SET "datajud_enabled" = true WHERE "datajud_enabled" = false;
UPDATE "organizations" SET "datajud_api_key_enc" = NULL WHERE "datajud_api_key_enc" IS NOT NULL;
