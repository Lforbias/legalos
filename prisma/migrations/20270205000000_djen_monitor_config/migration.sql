-- Configuração do monitoramento de publicações (no molde do Astrea): por OAB, por nome (PF/PJ) ou por CPF/CNPJ;
-- filtros contra homônimos; abrangência por tribunal; vários destinatários; descarte automático de duplicadas.
ALTER TABLE djen_monitors ALTER COLUMN oab_number DROP NOT NULL;
ALTER TABLE djen_monitors ALTER COLUMN oab_uf DROP NOT NULL;
ALTER TABLE djen_monitors ADD COLUMN kind text NOT NULL DEFAULT 'OAB';
ALTER TABLE djen_monitors ADD COLUMN search_term text;
ALTER TABLE djen_monitors ADD COLUMN person_type text;
ALTER TABLE djen_monitors ADD COLUMN require_terms text[] NOT NULL DEFAULT '{}';
ALTER TABLE djen_monitors ADD COLUMN exclude_terms text[] NOT NULL DEFAULT '{}';
ALTER TABLE djen_monitors ADD COLUMN courts text[] NOT NULL DEFAULT '{}';
ALTER TABLE djen_monitors ADD COLUMN recipient_ids uuid[] NOT NULL DEFAULT '{}';
ALTER TABLE djen_monitors ADD COLUMN auto_discard_duplicates boolean NOT NULL DEFAULT false;
ALTER TABLE djen_monitors ADD CONSTRAINT djen_monitors_kind_check CHECK (kind IN ('OAB', 'NAME', 'DOCUMENT'));
ALTER TABLE djen_monitors ADD CONSTRAINT djen_monitors_person_type_check CHECK (person_type IS NULL OR person_type IN ('PF', 'PJ'));
ALTER TABLE djen_monitors ADD CONSTRAINT djen_monitors_identity_check CHECK (
  (kind = 'OAB' AND oab_number IS NOT NULL AND oab_uf IS NOT NULL) OR (kind <> 'OAB' AND search_term IS NOT NULL AND length(search_term) >= 3)
);
CREATE UNIQUE INDEX djen_monitors_org_kind_term_key ON djen_monitors (organization_id, kind, lower(search_term)) WHERE search_term IS NOT NULL;

-- Qual monitoramento trouxe a publicação (para mostrar o "nome pesquisado" também nas buscas por nome/CPF).
ALTER TABLE court_notices ADD COLUMN monitor_id uuid;
