-- LegalOS Busca (consulta pública). Só tabelas audience_*: nada aqui se liga a escritórios (tenants).
ALTER TABLE audience_settings ADD COLUMN busca_enabled boolean NOT NULL DEFAULT false;

-- Cache curto das respostas do DJEN (fonte pública) e marca de pausa quando a fonte recusa (403/429).
CREATE TABLE audience_busca_cache (
 key text PRIMARY KEY, payload jsonb NOT NULL, fetched_at timestamptz NOT NULL DEFAULT now(), expires_at timestamptz NOT NULL
);
CREATE INDEX audience_busca_cache_expires ON audience_busca_cache(expires_at);

-- Pedidos de remoção. O item fica oculto enquanto o status for diferente de 'recusada'.
CREATE TABLE audience_busca_removals (
 id uuid PRIMARY KEY,
 kind text NOT NULL CHECK(kind IN ('processo','oab','publicacao')),
 target text NOT NULL,
 name text NOT NULL, email text NOT NULL, reason text NOT NULL,
 status text NOT NULL DEFAULT 'pendente' CHECK(status IN ('pendente','mantida','recusada')),
 created_at timestamptz NOT NULL DEFAULT now(), decided_at timestamptz, decided_by uuid
);
CREATE INDEX audience_busca_removals_target ON audience_busca_removals(kind,target) WHERE status<>'recusada';

-- Funil: a busca vira uma origem de cadastro e de evento.
ALTER TABLE audience_members DROP CONSTRAINT audience_members_origin_check;
ALTER TABLE audience_members ADD CONSTRAINT audience_members_origin_check CHECK(origin IN ('blog','ferramenta','comunidade','busca'));
ALTER TABLE audience_events DROP CONSTRAINT audience_events_kind_check;
ALTER TABLE audience_events ADD CONSTRAINT audience_events_kind_check CHECK(kind IN ('tool_use','tool_save','signup','demo','busca'));
