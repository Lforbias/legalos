import { AI_UNAVAILABLE } from "@/lib/ai/unavailable";
import type { Metadata } from "next";
import Link from "next/link";
import { AccessDenied } from "@/components/layout/access-denied";
import { PageHeader } from "@/components/layout/page-header";
import { Alert } from "@/components/ui/alert";
import { Card, CardHeader } from "@/components/ui/card";
import { formatDateTime } from "@/lib/dates/format";
import { AgentGoalForm, AgentRunList } from "@/modules/agents/agent-ui";
import { ProposalList } from "@/modules/rute/rute-ui";
import { listRuns } from "@/server/agents/orchestrator/engine";
import { planAvailable } from "@/server/agents/orchestrator/planner";
import { can } from "@/server/context";
import { listProposals } from "@/server/services/rute-proposal.service";
import { getRuteSettings, RUTE_ENABLED } from "@/server/services/rute-settings.service";
import { requireTenant } from "@/server/session";

export const metadata: Metadata = { title: "RUTE" };

/**
 * Com a RUTE desligada no servidor (padrão), a página só informa a desativação.
 * Ligada (LEGALOS_RUTE_ENABLED=1), mostra o agente orquestrador (pedido → plano → execução) e as propostas,
 * que são o ponto de confirmação humana das escritas (stage_for_approval). Assistente, biblioteca e demais abas seguem desativados.
 */
export default async function RutePage() {
  const { ctx } = await requireTenant();
  if (!RUTE_ENABLED) return <Disabled />;
  if (!can(ctx, "ai:use")) return <AccessDenied />;

  const settings = await getRuteSettings(ctx);
  const [open, decided, runs, hasModel] = await Promise.all([listProposals(ctx, { status: "PENDING" }), listProposals(ctx, { status: "DECIDED" }), listRuns(ctx), planAvailable(ctx.organizationId)]);
  const agentReason = !settings.assistantEnabled ? "O assistente está desligado." : !hasModel ? AI_UNAVAILABLE : null;
  const tz = ctx.timezone;
  const map = (p: (typeof open)[number]) => ({
    id: p.id, kindLabel: p.kindLabel, risk: p.risk, title: p.title, payload: p.payload, via: p.via, connection: p.connection,
    caseTitle: p.caseTitle, status: p.status, proposerName: p.proposerName, createdAt: formatDateTime(p.createdAt, tz),
    expiresAt: formatDateTime(p.expiresAt, tz), decisionNote: p.decisionNote, resultId: p.resultId, resultType: p.resultType, caseId: p.caseId,
  });

  return (
    <div className="mx-auto max-w-5xl space-y-5">
      <PageHeader title="RUTE — Agente e propostas" description="Peça uma tarefa de várias etapas ao agente. Tudo que a IA quer criar ou alterar passa pelas propostas: nada é gravado antes de uma pessoa aprovar." />
      {settings.emergencyStop ? <Alert tone="error">Parada de emergência ativa neste escritório.</Alert> : null}
      {!settings.proposalsEnabled ? <Alert tone="info">As propostas estão desligadas neste escritório. A IA não consegue criar novas propostas até alguém ligá-las.</Alert> : null}
      <Card>
        <CardHeader title="Pedir ao agente" description="O agente monta um plano, consulta o que precisa e transforma cada escrita em proposta. Depois que você aprova, ele continua sozinho." />
        <div className="px-4 pb-4"><AgentGoalForm available={!agentReason} reason={agentReason} off={!settings.assistantEnabled} canEnable={can(ctx, "integrations:manage")} /></div>
      </Card>
      <Card>
        <CardHeader title="Execuções" description="As suas 15 execuções mais recentes, do LegalOS e de IAs externas pelo MCP." />
        <AgentRunList items={runs.map((r) => ({ id: r.id, goal: r.goal, state: r.state, summary: r.summary, channel: r.channel, createdAt: formatDateTime(r.createdAt, tz), steps: r.steps }))} />
      </Card>
      <Card>
        <CardHeader title={`Aguardando a sua decisão (${open.length})`} description="Revise, edite se quiser e aprove. Ações de maior risco pedem confirmação expressa." />
        <ProposalList items={open.map(map)} />
      </Card>
      <Card>
        <CardHeader title="Decididas" description="As 30 mais recentes." />
        <ProposalList items={decided.slice(0, 30).map(map)} />
      </Card>
    </div>
  );
}

function Disabled() {
  return (
    <div className="mx-auto max-w-3xl space-y-4">
      <PageHeader title="RUTE desativada" description="Os recursos da RUTE estão temporariamente indisponíveis." />
      <Alert tone="info">Assistente, propostas, conexões e atalhos da RUTE estão desativados.</Alert>
      <Link className="text-sm font-medium text-primary underline" href="/escritorio/administracao">Voltar à Administração &amp; Gestão</Link>
    </div>
  );
}
