import { Badge } from "@/components/ui/badge";
import { Card, CardBody, CardHeader } from "@/components/ui/card";
import { plural } from "@/lib/format/plural";
import { RunJobButton } from "@/modules/platform/developer-controls";
import { jobsOverview, openOpsAlerts, recentJobRuns, systemOverview, type JobState } from "@/server/services/developer.service";
import { summaryText, when, type PC } from "./shared";
import { Empty, FlagList, Table } from "./ui";

const STATE: Record<JobState, { tone: "success" | "danger" | "warning" | "neutral" | "info"; label: string }> = {
  ok: { tone: "success", label: "em dia" },
  error: { tone: "danger", label: "falhou" },
  stale: { tone: "warning", label: "atrasada" },
  never: { tone: "neutral", label: "nunca rodou" },
  running: { tone: "info", label: "rodando" },
};

export async function Saude({ pc }: { pc: PC }) {
  const [sys, jobs, runs, alerts] = await Promise.all([systemOverview(pc), jobsOverview(pc), recentJobRuns(pc, undefined, 25), openOpsAlerts(pc)]);
  return (
    <>
      <Card>
        <CardHeader title="Avisos abertos" description="Rotina parada ou com falha, baixa de pagamento com erro ou item preso. Os administradores da plataforma recebem um e-mail quando abre e outro quando normaliza." />
        <CardBody className="text-sm">
          {alerts.length ? (
            <ul className="space-y-1">
              {alerts.map((a) => <li key={a.key}><Badge tone="danger">aberto</Badge> <span className="ml-1">{a.label}</span> <span className="text-muted">· desde {when(a.openedAt)}{a.notifiedAt ? "" : " · e-mail ainda não enviado"}</span></li>)}
            </ul>
          ) : <p className="text-muted">Nenhum aviso aberto.</p>}
        </CardBody>
      </Card>
      <Card>
        <CardHeader title="Sistema" description="Estado do servidor e das configurações (só “configurado ou ausente”, nunca o valor)." />
        <CardBody className="space-y-3 text-sm">
          <p className="flex flex-wrap gap-x-6 gap-y-1">
            <span>Banco: {sys.database ? <Badge tone="success">responde</Badge> : <Badge tone="danger">fora do ar</Badge>}</span>
            <span>Migrações: {sys.migrations ? <Badge tone="success">aplicadas</Badge> : <Badge tone="danger">pendentes</Badge>}</span>
            <span>Agendador: {jobs.cronConfigured ? <Badge tone="success">CRON_SECRET definido</Badge> : <Badge tone="danger">CRON_SECRET ausente — rotinas paradas</Badge>}</span>
          </p>
          <p className="break-words text-muted">Node {sys.runtime.node} · ambiente {sys.runtime.env} · no ar há {sys.runtime.uptimeMin} min · memória {sys.runtime.rssMb} MB · {sys.orgs} {plural(sys.orgs, "escritório", "escritórios")} · fila de e-mails: {sys.queueMail} · fila de webhooks: {sys.queueHooks}</p>
          <FlagList flags={sys.flags} />
        </CardBody>
      </Card>
      <Card>
        <CardHeader title="Rotinas automáticas" description="O que o agendador do servidor executa. “Atrasada” = passou de 3× o intervalo esperado sem rodar." />
        <Table caption="Rotinas automáticas" head={["Rotina", "Situação", "Última execução", "Duração", "24 h (erros/total)", "Último resultado", "Ação"]}>
          {jobs.jobs.map((j) => (
            <tr key={j.key} className="align-top">
              <td><div className="font-medium">{j.label}</div><div className="text-xs text-muted">a cada {j.everyMin} min</div></td>
              <td><Badge tone={STATE[j.state].tone}>{STATE[j.state].label}</Badge></td>
              <td className="text-muted">{when(j.lastStartedAt)}</td>
              <td className="text-muted">{j.lastDurationMs != null ? `${j.lastDurationMs} ms` : "—"}</td>
              <td>{j.errors24}/{j.runs24}</td>
              <td className="text-xs text-muted">{j.lastError ?? (j.lastSummary ? summaryText(j.lastSummary) : "—")}</td>
              <td>{j.manual ? <RunJobButton job={j.key} /> : <span className="text-xs text-muted">só pelo agendador</span>}</td>
            </tr>
          ))}
        </Table>
        <p className="px-5 py-2 text-xs text-muted">Cobrança (assinaturas e lembretes no WhatsApp) não tem botão de disparo: segue só o agendador e as chaves do escritório.</p>
      </Card>
      <Card>
        <CardHeader title="Últimas execuções" />
        {runs.length === 0 ? <Empty>Nenhuma execução registrada ainda.</Empty> : (
          <Table caption="Histórico de execuções" head={["Quando", "Rotina", "Origem", "Resultado", "Duração", "Detalhe"]}>
            {runs.map((r) => (
              <tr key={r.id}>
                <td className="text-muted">{when(r.startedAt)}</td>
                <td>{r.job}</td>
                <td>{r.trigger === "MANUAL" ? "manual" : "agendador"}</td>
                <td>{r.status === "OK" ? <Badge tone="success">ok</Badge> : r.status === "ERROR" ? <Badge tone="danger">erro</Badge> : <Badge tone="info">rodando</Badge>}</td>
                <td className="text-muted">{r.durationMs != null ? `${r.durationMs} ms` : "—"}</td>
                <td className="text-xs text-muted">{r.error ?? (r.summary ? summaryText(r.summary) : "")}</td>
              </tr>
            ))}
          </Table>
        )}
      </Card>
    </>
  );
}
