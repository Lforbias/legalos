-- Credencial única do advogado por família de sistemas (PJe: um login nacional e um 2º fator para todos os tribunais).
-- Cada tribunal ligado passa a apontar para ela; a cópia em portal_accesses fica só por compatibilidade.
CREATE TABLE portal_identities (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  family text NOT NULL,
  auth_method text NOT NULL,
  certificate_id uuid REFERENCES certificates(id) ON DELETE SET NULL,
  secret_enc text NOT NULL,
  created_at timestamptz(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at timestamptz(3) NOT NULL
);
CREATE UNIQUE INDEX portal_identities_organization_id_user_id_family_key ON portal_identities (organization_id, user_id, family);

ALTER TABLE portal_accesses ADD COLUMN identity_id uuid REFERENCES portal_identities(id) ON DELETE SET NULL;
CREATE INDEX portal_accesses_identity_id_idx ON portal_accesses (identity_id);

-- Migra o que já existe: para cada advogado com PJe, a credencial do acesso validado mais recente (ou o mais recente).
INSERT INTO portal_identities (organization_id, user_id, family, auth_method, certificate_id, secret_enc, created_at, updated_at)
SELECT DISTINCT ON (organization_id, user_id) organization_id, user_id, 'pje', auth_method, certificate_id, secret_enc, created_at, CURRENT_TIMESTAMP
FROM portal_accesses
WHERE system = 'pje'
ORDER BY organization_id, user_id, (status = 'CONNECTED') DESC, last_login_at DESC NULLS LAST, updated_at DESC;

UPDATE portal_accesses pa SET identity_id = pi.id
FROM portal_identities pi
WHERE pa.system = 'pje' AND pi.family = 'pje' AND pi.organization_id = pa.organization_id AND pi.user_id = pa.user_id;
