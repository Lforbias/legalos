import { planGroups } from "@/server/services/platform-wave10.service";
import { SectionPicker } from "@/modules/platform/wave9-controls";
import { hiddenSections } from "@/server/services/platform-wave9.service";
import { AdminNotes } from "@/modules/platform/wave8-controls";
import { listNotes } from "@/server/services/platform-wave8.service";
import type { Metadata } from "next";
import Link from "next/link";
import { PageHeader } from "@/components/layout/page-header";
import { Badge } from "@/components/ui/badge";
import { Card, CardHeader } from "@/components/ui/card";
import { AdminSection, Kpi } from "@/modules/platform/admin-ui";
import { DailyDigestToggle } from "@/modules/platform/metrics-controls";
import { getMailer } from "@/lib/mail/mailer";
import { anomalies, retentionCohorts } from "@/server/services/platform-insights.service";
import { requirePlatform } from "@/server/platform";
import { listProposals } from "@/server/services/approvals.service";
import { listFeedbackReports } from "@/server/services/feedback.service";
import { integrationsHealth, platformOverview } from "@/server/services/platform.service";
import { metricsSettings } from "@/server/services/platform-metrics.service";
import { plural } from "@/lib/format/plural";

export const metadata: Metadata = { title: "Administração — visão geral" };
export const dynamic = "force-dynamic";

type Action = { area: string; tone: "danger" | "warning" | "info"; text: string; href: string };

export default async function AdminHome() {
  const { pc } = await requirePlatform();
  const [o, proposals, reports, health, settings, strange, cohorts] = await Promise.all([
    platformOverview(pc),
    listProposals(pc),
    listFeedbackReports(pc, { status: "PENDING" }, 1),
    integrationsHealth(pc),
    metricsSettings(pc),
    anomalies(pc),
    retentionCohorts(pc),
  ]);

  const hidden = await hiddenSections(pc);
  const groups = await planGroups(pc);
  const actions: Action[] = [];
  for (const a of strange) actions.push({ area: "Fora do normal", tone: a.direction === "alta" && a.label !== "Logins" && a.label !== "Cadastros de usuário" ? "danger" : "info", href: a.href, text: `${a.label}: ${a.yesterday} ontem, contra ${a.average} por dia nas duas semanas anteriores (${a.direction})` });
  const pending = proposals.pending.length;
  if (pending) actions.push({ area: "Aprovações", tone: "warning", href: "/admin/aprovacoes", text: `${pending} ${plural(pending, "mudança esperando", "mudanças esperando")} sua aprovação` });
  const { OPEN: open, IN_PROGRESS: inProgress } = reports.byStatus;
  if (open || inProgress) actions.push({ area: "Reportes", tone: open ? "warning" : "info", href: "/admin/reportes", text: `${open} ${plural(open, "reporte aberto", "reportes abertos")} e ${inProgress} em andamento` });

  if (!health.system.database) actions.push({ area: "Saúde", tone: "danger", href: "/admin/saude", text: "Banco de dados não responde" });
  if (!health.system.migrations) actions.push({ area: "Saúde", tone: "danger", href: "/admin/saude", text: "Há migrações do banco pendentes" });
  const failing = [...health.djen, ...health.mni].filter((i) => i.enabled && i.lastStatus === "ERROR").length;
  if (failing) actions.push({ area: "Saúde", tone: "danger", href: "/admin/saude", text: `${failing} ${plural(failing, "captura de intimações com erro", "capturas de intimações com erro")}` });
  const { expired, expiring30 } = health.certificates;
  if (expired || expiring30) actions.push({ area: "Saúde", tone: "warning", href: "/admin/saude", text: `Certificados digitais: ${expired} ${plural(expired, "vencido", "vencidos")} e ${expiring30} ${plural(expiring30, "vence", "vencem")} em 30 dias` });
  const missing = health.system.flags.filter((f) => !f.configured).length;
  if (missing) actions.push({ area: "Saúde", tone: "info", href: "/admin/saude", text: `${missing} ${plural(missing, "configuração ausente", "configurações ausentes")} no sistema` });

  if (o.users.locked) actions.push({ area: "Segurança", tone: "warning", href: "/admin/usuarios", text: `${o.users.locked} ${plural(o.users.locked, "conta bloqueada", "contas bloqueadas")} por tentativas` });
  if (o.security.failedLogins24 >= 20) actions.push({ area: "Segurança", tone: "danger", href: "/admin/auditoria", text: `${o.security.failedLogins24} logins com falha nas últimas 24 h` });

  const today = new Intl.DateTimeFormat("pt-BR", { weekday: "long", day: "numeric", month: "long", year: "numeric", timeZone: "America/Sao_Paulo" }).format(new Date());

  return (
    <div>
      <p className="admin-eyebrow mb-2">{today}</p>
      <PageHeader title="Visão geral da plataforma" description="Números reais de todos os escritórios, somente contagens, sem as contas de teste. O painel nunca mostra processos, clientes, documentos nem o teor de intimações." />

      <div className="mb-6 grid grid-cols-2 gap-3 xl:grid-cols-4">
        <Kpi featured href="/admin/escritorios?situacao=ativos" label="Escritórios ativos" value={o.organizations.active} hint={`${o.organizations.total} no total`} />
        <Kpi href="/admin/auditoria?acao=auth.login" label="Com atividade (7 dias)" value={o.organizations.activeLast7} hint="Escritórios que usaram o sistema" />
        <Kpi href="/admin/usuarios" label="Usuários ativos" value={o.users.active} hint={`${o.users.disabled} ${plural(o.users.disabled, "desativado", "desativados")}`} />
        <Kpi href="/admin/usuarios" label="Com 2FA" value={`${o.users.mfaPct}%`} hint={`${o.users.withMfa} de ${o.users.active}`} />
      </div>

      <AdminSection title="Precisa de você">
        {actions.length === 0 ? (
          <Card className="p-6 text-center text-sm text-muted">Nada pendente agora.</Card>
        ) : (
          <Card className="overflow-hidden">
            <ul className="divide-y divide-border">
              {actions.map((a) => (
                <li key={a.text}>
                  <Link href={a.href} className="flex flex-wrap items-center gap-x-3 gap-y-1 px-4 py-3.5 text-sm hover:bg-surface-2">
                    <Badge tone={a.tone}>{a.area}</Badge>
                    <span className="min-w-0 flex-1">{a.text}</span>
                    <span aria-hidden="true" className="text-muted">→</span>
                  </Link>
                </li>
              ))}
            </ul>
          </Card>
        )}
      </AdminSection>

      <SectionPicker hidden={hidden} />

      {hidden.includes("retencao") ? null : <AdminSection title="Quem fica, mês a mês">
        <Card className="overflow-x-auto">
          <table className="w-full min-w-[560px] text-left text-sm">
            <caption className="max-w-[90vw] px-4 pt-3 text-left text-xs text-muted sm:max-w-none">Escritórios que entraram em cada mês e quantos seguiram usando depois. “Mês 1” é o mês seguinte à entrada.</caption>
            <thead className="text-xs text-muted">
              <tr><th className="px-4 py-2">Entrada</th><th className="px-2">Entraram</th>{cohorts.map((_, i) => <th key={i} className="px-2">{i === 0 ? "No mês" : `Mês ${i}`}</th>)}</tr>
            </thead>
            <tbody>
              {cohorts.map((c) => (
                <tr key={c.month} className="border-t border-border tabular-nums">
                  <td className="px-4 py-2">{c.month.split("-").reverse().join("/")}</td>
                  <td className="px-2">{c.size}</td>
                  {c.kept.map((n, i) => <td key={i} className="px-2">{n === null ? "" : `${Math.round((n / c.size) * 100)}%`}</td>)}
                </tr>
              ))}
            </tbody>
          </table>
        </Card>
      </AdminSection>}

      {hidden.includes("grupos") ? null : <AdminSection title="Comparar por plano">
        <Card className="overflow-x-auto">
          <table className="w-full min-w-[420px] text-left text-sm tabular-nums">
            <thead className="text-xs text-muted"><tr><th className="px-4 py-2">Plano</th><th className="px-2">Escritórios</th><th className="px-2">Usaram na semana</th><th className="px-2">Pagando</th></tr></thead>
            <tbody>{groups.map((g) => <tr key={g.plan} className="border-t border-border"><td className="px-4 py-2">{g.plan}</td><td className="px-2">{g.offices}</td><td className="px-2">{g.active}</td><td className="px-2">{g.paying}</td></tr>)}</tbody>
          </table>
        </Card>
      </AdminSection>}

      {hidden.includes("numeros") ? null : <div className="mb-6 grid gap-3 lg:grid-cols-2">
        <Numbers title="Escritórios" rows={[["Total", o.organizations.total], ["Suspensos", o.organizations.suspended], ["Novos (30 dias)", o.organizations.new30]]} />
        <Numbers title="Segurança" rows={[["Bloqueados agora", o.users.locked], ["Logins (7 dias)", o.security.logins7], ["Logins com falha (24 h)", o.security.failedLogins24]]} />
        <Numbers title="Volume de dados" rows={[["Processos", o.volume.cases], ["Intimações em aberto", o.volume.openNotices], ["Prazos em aberto", o.volume.openDeadlines], ["Documentos", o.volume.documents]]} />
        <Numbers title="Assistente de IA (30 dias)" description="O custo depende do contrato com o provedor." rows={[["Chamadas", o.ai30.calls], ["Tokens de entrada", o.ai30.inputTokens], ["Tokens de saída", o.ai30.outputTokens]]} />
      </div>}

      {hidden.includes("anotacoes") ? null : <AdminSection title="Anotações do negócio">
        <Card className="p-4"><AdminNotes items={(await listNotes(pc)).map((n) => ({ id: n.id, on: n.noteOn, text: n.text }))} /></Card>
      </AdminSection>}
      {hidden.includes("resumo") ? null : <AdminSection title="Resumo do dia por e-mail">
        <Card className="flex flex-wrap items-center justify-between gap-3 p-4">
          <div className="min-w-0 text-sm">
            <p className="flex flex-wrap items-center gap-2"><Badge tone={settings.digestEnabled ? "success" : "neutral"}>{settings.digestEnabled ? "Ligado" : "Desligado"}</Badge>Todo dia, a partir das 8h, os administradores da plataforma recebem o que entrou, saiu e mudou. Só contagens.</p>
            <p className="mt-1 text-xs text-muted">{settings.digestSentOn ? `Último envio: ${settings.digestSentOn.split("-").reverse().join("/")}.` : "Nenhum resumo enviado ainda."}</p>
            {getMailer().delivers ? null : <p className="mt-1 text-xs text-warning">O envio de e-mail de verdade não está configurado: nada será enviado.</p>}
          </div>
          <DailyDigestToggle enabled={settings.digestEnabled} />
        </Card>
      </AdminSection>}
    </div>
  );
}

function Numbers({ title, description, rows }: { title: string; description?: string; rows: [string, number][] }) {
  return (
    <Card>
      <CardHeader title={title} description={description} />
      <dl className="divide-y divide-border px-5">
        {rows.map(([label, value]) => (
          <div key={label} className="flex items-baseline justify-between gap-3 py-2.5">
            <dt className="text-sm text-muted">{label}</dt>
            <dd className="admin-serif text-xl tabular-nums">{value.toLocaleString("pt-BR")}</dd>
          </div>
        ))}
      </dl>
    </Card>
  );
}
