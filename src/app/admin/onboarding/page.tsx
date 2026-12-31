import { Switch } from "@/modules/platform/wave12-controls";
import { nudgesSince, sampleCount, tourEnabled, tourFunnel } from "@/server/services/platform-wave12.service";
import { ChecklistEditor } from "@/modules/platform/wave10-controls";
import { CHECKLIST_IDS } from "@/lib/admin/wave10";
import { checklistText, importOverview } from "@/server/services/platform-wave10.service";
import { Card as Box10 } from "@/components/ui/card";
import type { Metadata } from "next";
import { PageHeader } from "@/components/layout/page-header";
import { Card, CardBody, CardHeader } from "@/components/ui/card";
import { LEGALOS_PLANS } from "@/config/pricing";
import { AdminSection, Kpi } from "@/modules/platform/admin-ui";
import { MilestoneForm } from "@/modules/platform/metrics-controls";
import { formatDate } from "@/lib/dates/format";
import { MILESTONES, milestoneReport } from "@/server/services/platform-metrics.service";
import { weeklyCohorts } from "@/lib/admin/insights";
import { payerHabits } from "@/server/services/platform-wave7.service";
import { signupAnswers } from "@/server/services/platform-ops.service";
import { requirePlatform } from "@/server/platform";
import { getWelcomeFunnelMetrics } from "@/server/services/welcome-onboarding.service";

export const metadata: Metadata = { title: "Administração — ativação Welcome" };
export const dynamic = "force-dynamic";

export default async function WelcomeMetricsPage() {
  const { pc } = await requirePlatform();
  const nudges = await nudgesSince();
  const tourOn = await tourEnabled();
  const tour = await tourFunnel(pc);
  const samples = await sampleCount(pc);
  const imports = await importOverview(pc);
  const texts = await checklistText();
  const stepNames = { client: "Primeiro cliente", case: "Primeiro processo", team: "Convidar equipe", documents: "Documentos", messaging: "Atendimento" };
  const [metrics, report] = await Promise.all([getWelcomeFunnelMetrics(pc), milestoneReport(pc)]);
  const selections = Object.entries(metrics.planSelections).map(([key, count]) => ({ key, count, label: LEGALOS_PLANS.find((plan) => plan.id === key)?.name ?? (key === "unspecified" ? "Sem seleção" : key) }));
  const actionLabels = { client: "Primeiro cliente", case: "Primeiro processo/caso", team: "Ativação da equipe", documents: "Primeiro documento", messaging: "Atendimento conectado" };
  const answers = await signupAnswers(pc);
  const habits = await payerHabits(pc);
  return (
    <div className="space-y-5">
      <PageHeader title="Ativação do LegalOS Welcome" description="Métricas agregadas do cadastro e das primeiras ações. Contas de teste não contam. O painel não exibe e-mails nem conteúdo dos escritórios." />
      <AdminSection title="Marco que vale">
        <Card>
          <CardHeader title="Qual ação mostra que o escritório pegou?" description="Vale a primeira vez que o escritório fez, mesmo antes de você escolher o marco." />
          <CardBody className="space-y-4">
            <MilestoneForm options={Object.entries(MILESTONES)} current={report?.milestone ?? null} />
            {report ? (
              <>
                <div className="grid grid-cols-2 gap-3 md:grid-cols-3">
                  <Kpi featured label="Chegaram lá" value={`${report.pct}%`} hint={`${report.reached.length} de ${report.total} escritórios`} />
                  <Kpi label="Ainda não" value={report.pending.length} />
                  <Kpi label="Tempo até chegar lá" value={typicalDays(report.reached.map((r) => r.days!))} hint="Metade dos escritórios levou isso ou menos" />
                </div>
                <MilestoneList title="Quem atingiu" empty="Nenhum escritório atingiu o marco ainda." rows={report.reached.map((r) => ({ id: r.id, name: r.name, detail: `em ${formatDate(r.reachedAt!)} · ${r.days === 0 ? "no primeiro dia" : `${r.days} ${r.days === 1 ? "dia" : "dias"} após o cadastro`}` }))} />
                <MilestoneList title="Quem ainda não atingiu" empty="Todos atingiram o marco." rows={report.pending.map((r) => ({ id: r.id, name: r.name, detail: `cadastrado em ${formatDate(r.createdAt)}` }))} />
              </>
            ) : null}
          </CardBody>
        </Card>
      </AdminSection>
      <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
        <Kpi label="Cadastros iniciados" value={metrics.started} />
        <Kpi label="Escritórios criados" value={metrics.completed} />
        <Kpi label="Códigos-presente resgatados" value={metrics.redeemedGiftCodes} />
        <Kpi label="Pagamentos confirmados" value={metrics.paidOrganizations} hint="Organizações com fatura paga" />
      </div>
      {report ? (
        <AdminSection title="Turmas por semana">
          <Card>
            <CardHeader title="Chegaram ao marco em até 7 dias" description="Uma linha por semana de cadastro, sempre com a mesma janela." />
            <CardBody className="space-y-1 text-sm">
              {weeklyCohorts([...report.reached, ...report.pending]).map((w) => (
                <div key={w.start.toISOString()} className="flex justify-between gap-3"><span>Semana de {w.start.toLocaleDateString("pt-BR", { timeZone: "UTC" })}{w.open ? <span className="text-muted"> · ainda em aberto</span> : null}</span><span className="tabular-nums">{w.reached} de {w.total} ({w.pct}%)</span></div>
              ))}
            </CardBody>
          </Card>
        </AdminSection>
      ) : null}
      <AdminSection title="O que quem paga fez antes">
        <Card>
          <CardHeader title="Primeiros 7 dias, em média" description="Compara quem chegou a pagar com quem não pagou. É correlação, não prova de causa." />
          <CardBody className="overflow-x-auto text-sm">
            <table className="w-full text-left">
              <thead className="text-xs text-muted"><tr><th className="py-1">Grupo</th><th>Escritórios</th><th>Clientes</th><th>Processos</th><th>Pessoas</th></tr></thead>
              <tbody>{([["Pagou", habits.paid], ["Não pagou", habits.unpaid]] as const).map(([label, g]) => <tr key={label} className="border-t border-border tabular-nums"><td className="py-1">{label}</td><td>{g.offices}</td><td>{g.clients.toFixed(1).replace(".", ",")}</td><td>{g.cases.toFixed(1).replace(".", ",")}</td><td>{g.members.toFixed(1).replace(".", ",")}</td></tr>)}</tbody>
            </table>
          </CardBody>
        </Card>
      </AdminSection>
      <AdminSection title="Respostas do cadastro">
        <p className="mb-2 text-xs text-muted">Somado dos {answers.total} {answers.total === 1 ? "cadastro" : "cadastros"} mais recentes. Ninguém é identificado.</p>
        <div className="grid gap-4 md:grid-cols-2">
          {([["Maiores dores", answers.pains], ["Áreas de atuação", answers.areas], ["Tamanho da equipe", answers.teams], ["Cidades", answers.cities]] as const).map(([title, rows]) => (
            <Card key={title}>
              <CardHeader title={title} />
              <CardBody className="space-y-2 text-sm">{rows.length ? rows.map((r) => <div key={r.label} className="flex justify-between gap-3"><span className="min-w-0 break-words">{r.label}</span><strong className="tabular-nums">{r.count}</strong></div>) : <p className="text-muted">Sem respostas ainda.</p>}</CardBody>
            </Card>
          ))}
        </div>
      </AdminSection>
      <AdminSection title="Detalhes do cadastro e da ativação">
        <div className="grid gap-4 lg:grid-cols-2">
          <Card>
            <CardHeader title="Caminho de ativação escolhido" description="Seleção no cadastro, sem representar contratação." />
            <CardBody className="space-y-2 text-sm">
              {(["TRIAL", "GIFT", "SUBSCRIPTION"] as const).map((path) => <div key={path} className="flex justify-between"><span>{path === "TRIAL" ? "Avaliação gratuita" : path === "GIFT" ? "Código-presente" : "Assinatura"}</span><strong className="tabular-nums">{metrics.activationPaths[path]}</strong></div>)}
            </CardBody>
          </Card>
          <Card>
            <CardHeader title="Cadastros parados há mais de 7 dias" description="Última etapa salva antes de o cadastro ficar inativo." />
            <CardBody className="space-y-2 text-sm">{metrics.staleByStep.length ? metrics.staleByStep.map(({ step, count }) => <div key={step} className="flex justify-between"><span>Etapa {step}</span><strong className="tabular-nums">{count}</strong></div>) : <p className="text-muted">Nenhum cadastro parado.</p>}</CardBody>
          </Card>
          <Card>
            <CardHeader title="Planos escolhidos" description="Seleção salva durante o cadastro; não significa contratação ou cobrança." />
            <CardBody className="space-y-2 text-sm">{selections.length ? selections.map(({ key, label, count }) => <div key={key} className="flex justify-between"><span>{label}</span><strong className="tabular-nums">{count}</strong></div>) : <p className="text-muted">Ainda não há seleções.</p>}</CardBody>
          </Card>
          <Card>
            <CardHeader title="Primeiras ações concluídas" description="Concluídas quando o LegalOS encontra o registro correspondente no escritório." />
            <CardBody className="space-y-2 text-sm">{Object.entries(actionLabels).map(([key, label]) => <div key={key} className="flex justify-between"><span>{label}</span><strong className="tabular-nums">{metrics.firstActions[key] ?? 0}</strong></div>)}</CardBody>
          </Card>
        </div>
      </AdminSection>
      <p className="text-xs text-muted">Pagamentos confirmados são organizações do Welcome com fatura paga confirmada pelo provedor. A homologação do Asaas segue pendente; o indicador só muda após confirmação registrada pelo webhook.</p>
      <section aria-label="Importações">
        <h2 className="admin-eyebrow mb-2">Importações dos últimos 30 dias</h2>
        <Box10 className="p-4 text-sm">
          {imports.length === 0 ? <p className="text-muted">Nenhuma importação.</p> : (
            <ul className="divide-y divide-border">{imports.map((i) => <li key={i.id} className="flex flex-wrap justify-between gap-2 py-1"><span>{i.office} · {i.at.toLocaleDateString("pt-BR", { timeZone: "America/Sao_Paulo" })}</span><span className="text-muted">{i.created} criados · {i.existing} já existiam · {i.problems} com problema</span></li>)}</ul>
          )}
        </Box10>
      </section>
      <section aria-label="Primeiros dias">
        <h2 className="admin-eyebrow mb-2">Primeiros dias</h2>
        <Box10 className="space-y-3 p-4 text-sm">
          <Switch kind="nudges" on={Boolean(nudges)} label="Mandar e-mails ao responsável conforme o que ele ainda não fez (só escritórios criados depois de ligar)" />
          <Switch kind="tour" on={tourOn} label="Mostrar o passeio pelas telas no painel do escritório" />
          <p className="text-muted">Passeio: {tour.map((t) => `${t.title} ${t.seen}`).join(" · ")} · {samples} escritórios com o exemplo criado.</p>
        </Box10>
      </section>
      <section aria-label="Roteiro inicial">
        <h2 className="admin-eyebrow mb-2">Textos do roteiro inicial</h2>
        <Box10 className="p-4"><ChecklistEditor items={CHECKLIST_IDS.map((id) => ({ id, label: stepNames[id], title: texts[id]?.title ?? "", detail: texts[id]?.detail ?? "", href: texts[id]?.href ?? "" }))} /></Box10>
      </section>
    </div>
  );
}

function MilestoneList({ title, empty, rows }: { title: string; empty: string; rows: { id: string; name: string; detail: string }[] }) {
  return (
    <div>
      <h3 className="admin-eyebrow mb-1">{title}</h3>
      {rows.length === 0 ? <p className="text-sm text-muted">{empty}</p> : (
        <ul aria-label={title} className="max-h-80 divide-y divide-border overflow-y-auto text-sm">
          {rows.map((r) => (
            <li key={r.id} className="flex flex-wrap items-baseline justify-between gap-x-3 py-2">
              <span className="min-w-0 break-words">{r.name}</span>
              <span className="text-muted">{r.detail}</span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/** Mediana: um escritório que demorou demais não distorce o número. */
function typicalDays(days: number[]) {
  if (!days.length) return "—";
  const d = [...days].sort((a, b) => a - b);
  const mid = d.length >> 1;
  const m = d.length % 2 ? d[mid]! : Math.round((d[mid - 1]! + d[mid]!) / 2);
  return m === 0 ? "mesmo dia" : `${m} ${m === 1 ? "dia" : "dias"}`;
}
