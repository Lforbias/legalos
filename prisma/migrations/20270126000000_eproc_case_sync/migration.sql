-- Sincronização de processo eproc pelo robô do cofre (motor único): novo tipo de trabalho e ponto de sincronização por processo.
ALTER TABLE robot_jobs DROP CONSTRAINT robot_jobs_kind_check;
ALTER TABLE robot_jobs ADD CONSTRAINT robot_jobs_kind_check
  CHECK (kind IN ('LOGIN_TEST', 'SYNC_NOTICES', 'SYNC_PORTFOLIO', 'SYNC_CASE'));

CREATE TABLE eproc_case_sync_states (
  organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  case_id UUID NOT NULL REFERENCES cases(id) ON DELETE CASCADE,
  target TEXT NOT NULL,
  state JSONB NOT NULL DEFAULT '{}'::jsonb,
  updated_at TIMESTAMPTZ(3) NOT NULL DEFAULT now(),
  PRIMARY KEY (organization_id, case_id, target)
);
