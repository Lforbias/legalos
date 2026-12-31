-- Trilha de auditoria com selo encadeado. Só eventos gravados daqui em diante recebem selo;
-- os antigos ficam como estão e não entram na conferência.
-- A cadeia não tem chaves estrangeiras: guarda o escritório e o usuário originais mesmo se forem apagados.
CREATE TABLE audit_chain (
  seq             bigint PRIMARY KEY,
  audit_id        uuid NOT NULL,
  organization_id uuid,
  user_id         uuid,
  digest          text NOT NULL,
  prev_hash       text NOT NULL,
  hash            text NOT NULL
);
CREATE INDEX audit_chain_audit_id_idx ON audit_chain (audit_id);

-- Transações Serializable/RepeatableRead não enxergam a ponta atual: deixam o selo aqui, para encadear depois.
CREATE TABLE audit_chain_pending (
  id              bigserial PRIMARY KEY,
  audit_id        uuid NOT NULL,
  organization_id uuid,
  user_id         uuid,
  digest          text NOT NULL
);

CREATE TABLE audit_chain_head (
  id           integer PRIMARY KEY CHECK (id = 1),
  seq          bigint NOT NULL,
  hash         text NOT NULL,
  installed_at timestamptz NOT NULL DEFAULT now()
);
INSERT INTO audit_chain_head (id, seq, hash) VALUES (1, 0, 'genesis');

CREATE TABLE audit_chain_check (
  id         bigserial PRIMARY KEY,
  checked_at timestamptz NOT NULL DEFAULT now(),
  ok         boolean NOT NULL,
  total      bigint NOT NULL,
  head_hash  text,
  problems   jsonb NOT NULL DEFAULT '[]'
);

CREATE FUNCTION audit_log_digest(a audit_logs, org uuid, uid uuid) RETURNS text LANGUAGE sql STABLE AS $$
  SELECT encode(sha256(convert_to(jsonb_build_array(a.id, org, uid, a.action, a.resource_type, a.resource_id, a.result::text,
    a.ip_address, a.user_agent, a.correlation_id, a.metadata, extract(epoch FROM a.created_at))::text, 'UTF8')), 'hex')
$$;

CREATE FUNCTION audit_chain_hash(prev text, seq bigint, audit_id uuid, digest text) RETURNS text LANGUAGE sql STABLE AS $$
  SELECT encode(sha256(convert_to(prev || '|' || seq::text || '|' || audit_id::text || '|' || digest, 'UTF8')), 'hex')
$$;

-- Só chamar com o bloqueio 727275 obtido. Nunca colide de número, para não travar quem está gravando auditoria.
CREATE FUNCTION audit_chain_link(p_audit uuid, p_org uuid, p_user uuid, p_digest text) RETURNS void LANGUAGE plpgsql AS $$
DECLARE
  head_seq bigint; head_hash text; last_seq bigint; next_seq bigint; next_hash text;
BEGIN
  SELECT seq, hash INTO head_seq, head_hash FROM audit_chain_head WHERE id = 1;
  SELECT coalesce(max(seq), 0) INTO last_seq FROM audit_chain;
  IF head_hash IS NULL THEN
    SELECT coalesce((SELECT c.hash FROM audit_chain c WHERE c.seq = last_seq), 'genesis') INTO head_hash;
    INSERT INTO audit_chain_head (id, seq, hash) VALUES (1, last_seq, head_hash);
    head_seq := last_seq;
  END IF;
  next_seq := greatest(head_seq, last_seq) + 1;
  next_hash := audit_chain_hash(head_hash, next_seq, p_audit, p_digest);
  INSERT INTO audit_chain (seq, audit_id, organization_id, user_id, digest, prev_hash, hash)
    VALUES (next_seq, p_audit, p_org, p_user, p_digest, head_hash, next_hash);
  UPDATE audit_chain_head SET seq = next_seq, hash = next_hash WHERE id = 1;
END $$;

CREATE FUNCTION audit_chain_drain() RETURNS void LANGUAGE plpgsql AS $$
DECLARE r record;
BEGIN
  PERFORM pg_advisory_xact_lock(727275);
  FOR r IN SELECT * FROM audit_chain_pending ORDER BY id LOOP
    PERFORM audit_chain_link(r.audit_id, r.organization_id, r.user_id, r.digest);
    DELETE FROM audit_chain_pending WHERE id = r.id;
  END LOOP;
END $$;

CREATE FUNCTION audit_chain_on_insert() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE d text;
BEGIN
  d := audit_log_digest(NEW, NEW.organization_id, NEW.user_id);
  IF current_setting('transaction_isolation') <> 'read committed' THEN
    INSERT INTO audit_chain_pending (audit_id, organization_id, user_id, digest) VALUES (NEW.id, NEW.organization_id, NEW.user_id, d);
    RETURN NULL;
  END IF;
  PERFORM audit_chain_drain();
  PERFORM audit_chain_link(NEW.id, NEW.organization_id, NEW.user_id, d);
  RETURN NULL;
END $$;

-- Adiado para o COMMIT: o bloqueio da cadeia dura só o instante de confirmar e não cria impasse com o resto da transação.
CREATE CONSTRAINT TRIGGER audit_logs_chain AFTER INSERT ON audit_logs
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION audit_chain_on_insert();
