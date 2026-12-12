-- Sessão do tribunal guardada após o login com navegador (cookies cifrados). A checagem periódica do PJe usa só HTTP
-- com ela; quando expira, o robô faz um novo login. Uma por acesso (escritório + advogado + tribunal).
CREATE TABLE portal_sessions (
  access_id uuid PRIMARY KEY REFERENCES portal_accesses(id) ON DELETE CASCADE,
  organization_id uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  cookies_enc text NOT NULL,
  painel_user_id integer,
  logged_in_at timestamptz(3) NOT NULL,
  expires_at timestamptz(3) NOT NULL,
  last_ok_at timestamptz(3),
  updated_at timestamptz(3) NOT NULL
);
CREATE INDEX portal_sessions_organization_id_idx ON portal_sessions (organization_id);

-- Checagem leve do PJe (só HTTP, com a sessão guardada): novo tipo de trabalho do robô.
ALTER TABLE robot_jobs DROP CONSTRAINT robot_jobs_kind_check;
ALTER TABLE robot_jobs ADD CONSTRAINT robot_jobs_kind_check
  CHECK (kind IN ('LOGIN_TEST', 'SYNC_NOTICES', 'SYNC_PORTFOLIO', 'SYNC_CASE', 'CHECK_UPDATES'));
