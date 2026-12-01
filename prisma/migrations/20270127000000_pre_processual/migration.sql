-- Pré-processual: etapa própria do caso antes de virar ação, vínculo com o lead do CRM e data em que virou processo judicial.
ALTER TABLE cases ADD COLUMN pre_stage TEXT;
ALTER TABLE cases ADD COLUMN lead_id UUID REFERENCES leads(id) ON DELETE SET NULL;
ALTER TABLE cases ADD COLUMN judicialized_at TIMESTAMPTZ(3);
ALTER TABLE cases ADD CONSTRAINT cases_pre_stage_check
  CHECK (pre_stage IS NULL OR pre_stage IN ('TRIAGEM', 'DOCUMENTACAO', 'NEGOCIACAO', 'NOTIFICACAO', 'PREPARO_INICIAL', 'RESOLVIDO_SEM_ACAO'));

-- Casos pré-processuais que já existem começam na triagem.
UPDATE cases SET pre_stage = 'TRIAGEM' WHERE nature = 'CASE' AND pre_stage IS NULL;

CREATE INDEX cases_lead_id_idx ON cases (lead_id) WHERE lead_id IS NOT NULL;
