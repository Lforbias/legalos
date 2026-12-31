import { db } from "@/lib/db/client";
import { TestPathButton } from "@/modules/platform/wave11-controls";
import { lastCustomerPath, oddRoutines } from "@/server/services/platform-wave11.service";
import type { Metadata } from "next";
import { Suspense } from "react";
import { PageHeader } from "@/components/layout/page-header";
import { Badge } from "@/components/ui/badge";
import { Card, CardBody, CardHeader } from "@/components/ui/card";
import { formatDateTime } from "@/lib/dates/format";
import { Kpi } from "@/modules/platform/admin-ui";
import { AckButton } from "@/modules/platform/wave7-controls";
import { blameBySource } from "@/lib/admin/insights";
import { MaintenanceControl, RunbookForm } from "@/modules/platform/ops-controls";
import { openAlerts, todayRuns } from "@/server/services/platform-ops.service";
import { RoutineGoal } from "@/modules/platform/wave9-controls";
import { routineGoals } from "@/server/services/platform-wave9.service";
import { ExpirySection } from "@/modules/platform/expiry-section";
import { requirePlatform } from "@/server/platform";
import { integrationsHealth } from "@/server/services/platform.service";
import { Empty, FlagList, SectionNav, Table } from "../developer/_components/ui";

export const metadata: Metadata = { title: "Administração — saúde e integrações" };
export const dynamic = "force-dynamic";

const status = (s: string | null) => (s === "OK" ? <Badge tone="success">ok</Badge> : s === "ERROR" ? <Badge tone="danger">erro</Badge> : <Badge tone="neutral">nunca rodou</Badge>);

export default async function HealthPage() {
  const { pc } = await requirePlatform();
  const [h, ops, runs] = await Promise.all([integrationsHealth(pc), openAlerts(pc), todayRuns(pc)]);
  const goals = await routineGoals(pc);
  const odd = await oddRoutines(pc);
  const path = await lastCustomerPath();
  const quotas = (await db.adminSetting.findMany({ where: { key: { startsWith: "quota:" } }, orderBy: { key: "asc" } })).map((q) => ({ provider: q.key.slice(6), ...(JSON.parse(q.value) as { at: string; limited: boolean; items: { kind: string; limit: number; remaining: number }[] }) }));
  const rows = [
    ...h.djen.map((d) => ({ kind: "DJEN", org: d.organization, label: d.label, enabled: d.enabled, at: d.lastSyncAt, status: d.lastStatus, msg: d.lastMessage })),
    ...h.mni.map((d) => ({ kind: `PJe ${d.jtr}`, org: d.organization, label: d.label, enabled: d.enabled, at: d.lastSyncAt, status: d.lastStatus, msg: d.lastMessage })),
  ];
  const blame = blameBySource([
    ...h.djen.map((d) => ({ ...d, source: "DJEN" })),
    ...h.mni.map((d) => ({ ...d, source: `PJe ${d.jtr}` })),
  ]);
  return (
    <div>
      <PageHeader title="Saúde e integrações" description="Estado do sistema e das integrações de todos os escritórios. Só mostra se cada chave está configurada, nunca o valor." />
      <div className="space-y-6">
        <SectionNav label="Seções de saúde" groups={[{ links: [["alertas", "Alertas"], ["hoje", "Hoje"], ["prazos", "Chaves e prazos"], ["sistema", "Sistema"], ["certificados", "Certificados digitais"], ["intimacoes", "Captura de intimações"]] }]} />
        <Card id="alertas" className="scroll-mt-24">
          <CardHeader title={`Alertas abertos (${ops.alerts.length})`} description="Cada alerta guarda o passo a passo do conserto, que vale para os próximos do mesmo tipo." />
          <CardBody className="space-y-3 text-sm">
            {ops.pausedUntil ? <p role="status"><Badge tone="warning">Em manutenção</Badge> Sem e-mails de alerta até {formatDateTime(ops.pausedUntil)}.</p> : null}
            <MaintenanceControl paused={Boolean(ops.pausedUntil)} />
            {ops.alerts.length === 0 ? <p className="text-muted">Nenhum alerta aberto.</p> : (
              <ul className="divide-y divide-border">
                {ops.alerts.map((a) => (
                  <li key={a.key} className="py-2">
                    <p>{a.label} <span className="text-muted">· desde {formatDateTime(a.openedAt)}</span></p>
                    {a.steps ? <p className="mt-1 whitespace-pre-wrap rounded-md border border-border p-2 text-xs">{a.steps}</p> : null}
                    {a.ackedAt ? <p className="text-xs text-muted">Visto em {formatDateTime(a.ackedAt)}</p> : <AckButton alertKey={a.key} />}
                    <RunbookForm kind={a.kind} steps={a.steps} />
                  </li>
                ))}
              </ul>
            )}
          </CardBody>
        </Card>
        <Card>
          <CardHeader title="Meta de estabilidade" description="Quanto cada rotina deu certo nos últimos 30 dias, contra a meta que você quiser acompanhar. Meta 0 apaga." />
          <CardBody className="divide-y divide-border text-sm">
            {goals.map((g) => (
              <div key={g.job} className="flex flex-wrap items-center justify-between gap-2 py-1.5">
                <span>{g.label} · {g.success === null ? "sem execução" : `${g.success.toLocaleString("pt-BR")}% de ${g.runs}`} {g.below ? <Badge tone="danger">abaixo da meta</Badge> : g.goal !== null && g.success !== null ? <Badge tone="success">na meta</Badge> : null}</span>
                <RoutineGoal job={g.job} label={g.label} goal={g.goal} />
              </div>
            ))}
          </CardBody>
        </Card>
        {odd.length ? (
          <Card>
            <CardHeader title="Rotinas fora do normal" description="Últimas 24 horas comparadas com os 14 dias anteriores." />
            <CardBody className="space-y-1 text-sm">{odd.map((o) => <p key={o.job}><strong>{o.label}</strong>: {o.why}.</p>)}</CardBody>
          </Card>
        ) : null}
        <Card>
          <CardHeader title="Cota dos fornecedores de IA" description="O que cada um informou na última resposta. Aviso quando sobra menos de 10%. O Gemini não informa o limite, só quando recusa." />
          <CardBody className="text-sm">
            {quotas.length === 0 ? <p className="text-muted">Nenhuma resposta com essa informação ainda.</p> : (
              <ul className="divide-y divide-border">{quotas.map((q) => <li key={q.provider} className="flex flex-wrap justify-between gap-2 py-1"><span>{q.provider} {q.limited ? <Badge tone="danger">recusou por limite</Badge> : q.items.some((i) => i.remaining < i.limit / 10) ? <Badge tone="warning">perto do teto</Badge> : <Badge tone="success">ok</Badge>}</span><span className="text-muted">{q.items.map((i) => `${i.kind}: sobram ${i.remaining.toLocaleString("pt-BR")} de ${i.limit.toLocaleString("pt-BR")}`).join(" · ")} · {formatDateTime(new Date(q.at))}</span></li>)}</ul>
            )}
          </CardBody>
        </Card>
        <Card>
          <CardHeader title="Caminho do cliente" description="Abre as portas de entrada como um visitante, sem entrar em conta nenhuma. Roda junto com os alertas." />
          <CardBody className="space-y-2 text-sm">
            {path ? (
              <>
                <p className="text-muted">Último teste em {formatDateTime(new Date(path.at))}</p>
                <ul className="divide-y divide-border">{path.results.map((r) => <li key={r.path} className="flex flex-wrap justify-between gap-2 py-1"><span><Badge tone={r.ok ? "success" : "danger"}>{r.ok ? "ok" : "falhou"}</Badge> {r.path}</span><span className="text-muted">{r.status || "sem resposta"} · {r.ms} ms</span></li>)}</ul>
              </>
            ) : <p className="text-muted">Ainda não foi testado.</p>}
            <TestPathButton />
          </CardBody>
        </Card>
        {blame.length ? (
          <Card>
            <CardHeader title="Culpa nossa ou deles?" description="Falhas das capturas agrupadas por fonte, contando escritórios." />
            <CardBody className="space-y-1 text-sm">{blame.map((b) => <div key={b.source} className="flex flex-wrap justify-between gap-3"><span>{b.source} · {b.failing} de {b.total} falhando</span><span className="text-muted">{b.verdict}</span></div>)}</CardBody>
          </Card>
        ) : null}
        <Card id="hoje" className="scroll-mt-24">
          <CardHeader title="Conferência do dia" description="O que cada rotina fez desde a meia-noite (horário de São Paulo)." />
          <Table caption="Rotinas de hoje" head={["Rotina", "Rodou", "Falhou", "Última"]}>
            {runs.map((r) => (
              <tr key={r.job}>
                <td>{r.label}</td>
                <td className="tabular-nums">{r.runs || <Badge tone="warning">não rodou</Badge>}</td>
                <td className="tabular-nums">{r.failed ? <Badge tone="danger">{r.failed}</Badge> : 0}</td>
                <td className="text-muted">{r.last ? formatDateTime(r.last) : "—"}</td>
              </tr>
            ))}
          </Table>
        </Card>
        <Suspense fallback={<Card id="prazos"><CardHeader title="Chaves e prazos a vencer" description="Verificando domínio e certificado…" /></Card>}>
          <ExpirySection pc={pc} />
        </Suspense>
        <Card id="sistema" className="scroll-mt-24">
          <CardHeader title="Sistema" />
          <CardBody className="space-y-3 text-sm">
            <p className="flex flex-wrap gap-x-6 gap-y-1">
              <span>Banco de dados: {h.system.database ? <Badge tone="success">responde</Badge> : <Badge tone="danger">fora do ar</Badge>}</span>
              <span>Migrações: {h.system.migrations ? <Badge tone="success">aplicadas</Badge> : <Badge tone="danger">pendentes</Badge>}</span>
            </p>
            <FlagList flags={h.system.flags} />
          </CardBody>
        </Card>
        <Card id="certificados" className="scroll-mt-24">
          <CardHeader title="Certificados digitais" description="Contagem em todos os escritórios (sem nomes nem titulares)." />
          <CardBody className="grid grid-cols-2 gap-3 lg:grid-cols-4">
            <Kpi label="Válidos" value={h.certificates.active} />
            <Kpi label="Vencem em 30 dias" value={h.certificates.expiring30} />
            <Kpi label="Vencidos (não revogados)" value={h.certificates.expired} />
            <Kpi label="Escritórios com DataJud ligado" value={h.datajudOrgs} />
          </CardBody>
        </Card>
        <Card id="intimacoes" className="scroll-mt-24">
          <CardHeader title="Captura de intimações" description="DJEN por OAB e PJe/MNI por tribunal, com o resultado da última verificação." />
          {rows.length === 0 ? (
            <Empty>Nenhum monitoramento cadastrado.</Empty>
          ) : (
            <Table caption="Integrações de captura" head={["Tipo", "Escritório", "Nome", "Ligado", "Última verificação", "Resultado"]}>
              {rows.map((r, i) => (
                <tr key={i}>
                  <td>{r.kind}</td>
                  <td>{r.org}</td>
                  <td className="text-muted">{r.label}</td>
                  <td>{r.enabled ? "sim" : "não"}</td>
                  <td className="text-muted">{r.at ? formatDateTime(r.at) : "—"}</td>
                  <td>{status(r.status)} {r.status === "ERROR" && r.msg ? <span className="text-xs text-muted">{r.msg}</span> : null}</td>
                </tr>
              ))}
            </Table>
          )}
        </Card>
      </div>
    </div>
  );
}
