-- Link de convite do portal guardado cifrado (AES-256-GCM) para o advogado rever/copiar.
ALTER TABLE "invitations" ADD COLUMN "token_enc" TEXT;
ALTER TABLE "invitations" ADD COLUMN "link_revealed_at" TIMESTAMPTZ(3);

-- Só convites de portal (com cliente) podem guardar o link.
ALTER TABLE "invitations" ADD CONSTRAINT "invitations_token_enc_portal_only" CHECK ("token_enc" IS NULL OR "client_id" IS NOT NULL);

-- Aceito ou revogado, por qualquer caminho: a cópia cifrada é apagada. (Expirado: apagado pela rotina.)
CREATE FUNCTION "invitations_wipe_token_enc"() RETURNS trigger AS $$
BEGIN
  IF NEW."accepted_at" IS NOT NULL OR NEW."revoked_at" IS NOT NULL THEN
    NEW."token_enc" := NULL;
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER "invitations_wipe_token_enc" BEFORE INSERT OR UPDATE ON "invitations"
  FOR EACH ROW EXECUTE FUNCTION "invitations_wipe_token_enc"();
