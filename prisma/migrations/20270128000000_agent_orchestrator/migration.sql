-- MCP Central, Fase 2: orquestrador sequencial (plano → execução encadeada → checkpoint de aprovação → retomada).
ALTER TABLE agent_runs ADD COLUMN plan JSONB;
ALTER TABLE agent_runs ADD COLUMN scopes TEXT[] NOT NULL DEFAULT ARRAY['read','propose']::TEXT[];
ALTER TABLE agent_runs ADD COLUMN summary TEXT;
ALTER TABLE agent_runs DROP CONSTRAINT agent_runs_state_check;
ALTER TABLE agent_runs ADD CONSTRAINT agent_runs_state_check
  CHECK (state IN ('OPEN', 'PLANNING', 'RUNNING', 'WAITING_APPROVAL', 'DONE', 'FAILED', 'CANCELED'));
ALTER TABLE agent_steps ADD COLUMN plan_step TEXT;
