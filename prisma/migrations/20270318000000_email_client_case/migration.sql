-- E-mail ligado ao cliente e ao processo (Linha completa). Só acrescenta.
ALTER TABLE chat_email_conversations
  ADD COLUMN client_id uuid REFERENCES clients(id) ON DELETE SET NULL,
  ADD COLUMN case_id uuid REFERENCES cases(id) ON DELETE SET NULL;
CREATE INDEX chat_email_conversations_client ON chat_email_conversations(organization_id, client_id);
CREATE INDEX chat_email_conversations_case ON chat_email_conversations(organization_id, case_id);

-- E-mails que já chegaram: a mesma regra dos novos, só quando o endereço é de um único cliente.
WITH address AS (
  SELECT organization_id, id AS client_id, lower(trim(email)) AS email FROM clients WHERE deleted_at IS NULL AND email IS NOT NULL
  UNION
  SELECT c.organization_id, c.id, lower(trim(k.email)) FROM client_contacts k JOIN clients c ON c.id = k.client_id WHERE c.deleted_at IS NULL AND k.email IS NOT NULL
), single AS (
  SELECT organization_id, email, (array_agg(client_id))[1] AS client_id FROM address GROUP BY 1, 2 HAVING count(DISTINCT client_id) = 1
)
UPDATE chat_email_conversations t SET client_id = s.client_id
FROM single s WHERE s.organization_id = t.organization_id AND s.email = lower(t.contact_email);
