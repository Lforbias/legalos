-- "Seu cliente foi processado": monitoramento do DJEN ligado a um cliente do escritório.
ALTER TABLE "djen_monitors" ADD COLUMN "client_id" UUID REFERENCES "clients"("id") ON DELETE SET NULL;
CREATE INDEX "djen_monitors_client_id_idx" ON "djen_monitors"("client_id");
