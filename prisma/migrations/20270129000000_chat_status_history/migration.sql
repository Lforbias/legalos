-- Painel do Chat: histórico de cada mudança de situação do atendimento (Aberto, Em atendimento, Aguardando...).
-- Gravado por trigger para pegar todas as origens: troca manual, macro, reabertura automática, resposta humana e importação.
-- Base do "tempo médio em cada situação" e do "tempo até resolver"; não há histórico anterior a esta migração.
CREATE TABLE whatsapp_service_status_events (
  id bigserial PRIMARY KEY,
  organization_id uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  conversation_id uuid NOT NULL REFERENCES whatsapp_conversations(id) ON DELETE CASCADE,
  from_status text,
  to_status text NOT NULL,
  created_at timestamptz(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX whatsapp_service_status_events_org_idx ON whatsapp_service_status_events (organization_id, created_at);
CREATE INDEX whatsapp_service_status_events_conv_idx ON whatsapp_service_status_events (conversation_id, created_at);

CREATE FUNCTION log_chat_service_status() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    INSERT INTO whatsapp_service_status_events (organization_id, conversation_id, from_status, to_status, created_at)
    VALUES (NEW.organization_id, NEW.id, NULL, NEW.service_status, LEAST(NEW.created_at, CURRENT_TIMESTAMP));
  ELSIF NEW.service_status IS DISTINCT FROM OLD.service_status THEN
    INSERT INTO whatsapp_service_status_events (organization_id, conversation_id, from_status, to_status)
    VALUES (NEW.organization_id, NEW.id, OLD.service_status, NEW.service_status);
  END IF;
  RETURN NULL;
END $$;
CREATE TRIGGER whatsapp_service_status_log AFTER INSERT OR UPDATE OF status, service_status ON whatsapp_conversations
  FOR EACH ROW EXECUTE FUNCTION log_chat_service_status();

-- Ponto de partida: a situação atual de cada conversa ainda não encerrada passa a contar a partir de agora.
INSERT INTO whatsapp_service_status_events (organization_id, conversation_id, from_status, to_status)
SELECT organization_id, id, NULL, service_status FROM whatsapp_conversations WHERE service_status NOT IN ('RESOLVED', 'CLOSED');
