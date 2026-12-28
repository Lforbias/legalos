-- Jurimetria do juízo: resultado da pesquisa no DJEN guardado por 7 dias (evita repetir a consulta à fonte pública).
CREATE TABLE "jurimetry_cache" (
  "id" UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  "organization_id" UUID NOT NULL REFERENCES "organizations"("id") ON DELETE CASCADE,
  "key" TEXT NOT NULL,
  "result" JSONB NOT NULL,
  "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX "jurimetry_cache_org_key" ON "jurimetry_cache"("organization_id", "key");
