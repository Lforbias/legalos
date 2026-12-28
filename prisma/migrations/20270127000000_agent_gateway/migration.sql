-- MCP Central (gateway de agentes), Fase 1: trace por cadeia, passos auditáveis e idempotência por chave natural.
CREATE TABLE agent_runs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  channel TEXT NOT NULL CHECK (channel IN ('ASSISTANT', 'MCP', 'API', 'AGENT')),
  connection TEXT,
  goal TEXT,
  state TEXT NOT NULL DEFAULT 'OPEN' CHECK (state IN ('OPEN', 'WAITING_APPROVAL', 'DONE', 'FAILED', 'CANCELED')),
  created_at TIMESTAMPTZ(3) NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ(3) NOT NULL DEFAULT now()
);
CREATE INDEX agent_runs_org_user_created_idx ON agent_runs (organization_id, user_id, created_at);

CREATE TABLE agent_steps (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  run_id UUID NOT NULL REFERENCES agent_runs(id) ON DELETE CASCADE,
  seq INT NOT NULL,
  sector TEXT NOT NULL,
  tool TEXT NOT NULL,
  policy TEXT NOT NULL CHECK (policy IN ('auto', 'stage_for_approval')),
  status TEXT NOT NULL CHECK (status IN ('DONE', 'PENDING_APPROVAL', 'REPLAYED', 'ERROR')),
  idempotency_key TEXT,
  output_ids JSONB,
  proposal_id UUID,
  error_code TEXT,
  ms INT NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ(3) NOT NULL DEFAULT now(),
  CONSTRAINT agent_steps_run_seq_key UNIQUE (run_id, seq)
);
CREATE INDEX agent_steps_org_created_idx ON agent_steps (organization_id, created_at);

-- Chave no escopo do escritório: "nat:<tool>:<chave natural>" (vale para todo o escritório) ou "usr:<userId>:..." (por pessoa).
CREATE TABLE agent_idempotency (
  organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  key TEXT NOT NULL,
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  request_hash TEXT NOT NULL,
  state TEXT NOT NULL CHECK (state IN ('RUNNING', 'DONE', 'UNKNOWN')),
  result JSONB,
  trace_id UUID,
  created_at TIMESTAMPTZ(3) NOT NULL DEFAULT now(),
  PRIMARY KEY (organization_id, key)
);

ALTER TABLE ai_proposals ADD COLUMN trace_id UUID;
CREATE INDEX ai_proposals_org_trace_idx ON ai_proposals (organization_id, trace_id) WHERE trace_id IS NOT NULL;
ALTER TABLE ai_tool_logs ADD COLUMN trace_id UUID;
CREATE INDEX ai_tool_logs_org_trace_idx ON ai_tool_logs (organization_id, trace_id) WHERE trace_id IS NOT NULL;
