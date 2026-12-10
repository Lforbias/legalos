import Link from "next/link";
import { Alert } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Card, CardBody, CardHeader } from "@/components/ui/card";
import { formatDateTime } from "@/lib/dates/format";
import type { LinkageOverview, LinkTone } from "@/server/services/court-linkage.service";

const TONE: Record<LinkTone, "success" | "warning" | "danger" | "neutral"> = { ok: "success", warning: "warning", error: "danger", neutral: "neutral" };
const STATUS: Record<string, string> = { CONNECTED: "login validado", CONNECTING: "validando login", PENDING: "aguardando validação", QUEUED: "na fila", FAILED: "login falhou", ERROR: "erro", DISCONNECTED: "desconectado" };
const JOB: Record<string, string> = { LOGIN_TEST: "teste de login", SYNC_PORTFOLIO: "leitura do acervo", SYNC_CASE: "sincronização de processo", CHECK_UPDATES: "checagem de novidades", SYNC_NOTICES: "leitura de intimações" };
const JOB_STATUS: Record<string, string> = { QUEUED: "na fila", RUNNING: "rodando", DONE: "concluído", FAILED: "falhou", WAITING_PERSON: "esperando uma pessoa", CANCELLED: "cancelado" };

function Stat({ label, value, tone }: { label: string; value: number; tone?: string }) {
  return (
    <div className="rounded-lg border border-border px-3 py-2">
      <div className={`text-xl font-semibold ${tone ?? ""}`}>{value}</div>
      <div className="text-xs text-muted">{label}</div>
    </div>
  );
}

export function LinkagePanel({ data, timezone }: { data: LinkageOverview; timezone: string }) {
  const t = data.totals;
  return (
    <Card className="mb-6">
      <CardHeader title="Situação da vinculação com os tribunais" description="Para cada tribunal onde o escritório tem processos: se existe robô, se o acesso está ligado, o que aconteceu na última rodada e quais processos ainda não foram buscados." />
      <CardBody className="space-y-4 text-sm">
        <div className="grid grid-cols-2 gap-2 sm:grid-cols-4 lg:grid-cols-7">
          <Stat label="Processos ativos" value={t.cases} />
          <Stat label="Com número CNJ" value={t.withCnj} />
          <Stat label="Em tribunal com robô" value={t.covered} />
          <Stat label="Sincronizados" value={t.synced} tone="text-success" />
          <Stat label="Falharam" value={t.failed} tone={t.failed ? "text-danger" : ""} />
          <Stat label="Nunca buscados" value={t.never} tone={t.never ? "text-warning" : ""} />
          <Stat label="Só pelo Diário (sem robô)" value={t.withoutConnector} />
        </div>
        {data.workerStalled ? <Alert tone="error">Há trabalho do robô parado na fila há mais de 15 minutos. O serviço do robô no servidor pode estar parado: nenhum tribunal será atualizado até ele voltar.</Alert> : null}
        {!data.courts.length ? <p className="text-muted">Nenhum processo com número CNJ e nenhum tribunal ligado.</p> : null}
        <div className="divide-y divide-border rounded-lg border border-border">
          {data.courts.map((c) => (
            <details key={c.court} className="group" open={c.diagnosis.tone === "error"}>
              <summary className="flex cursor-pointer flex-wrap items-center gap-x-3 gap-y-1 px-3 py-2.5 hover:bg-surface-2">
                <span className="w-20 font-semibold">{c.court}</span>
                <Badge tone={TONE[c.diagnosis.tone]}>{c.diagnosis.title}</Badge>
                <span className="text-xs text-muted">
                  {c.cases} processo(s){c.connectors.length ? ` · ${c.synced} sincronizado(s) · ${c.failed} falha(s) · ${c.never} nunca buscado(s)` : ""}
                </span>
                {c.connectors.length ? <span className="ml-auto text-xs text-muted">{[...new Set(c.connectors.map((x) => (x.system === "pje" ? "PJe" : "eproc")))].join(" + ")}</span> : <span className="ml-auto text-xs text-muted">sem robô</span>}
              </summary>
              <div className="space-y-3 bg-surface-2/40 px-3 pb-3 pt-1">
                <p><strong>Por quê:</strong> {c.diagnosis.detail}</p>
                {c.accesses.length ? (
                  <ul className="space-y-1 text-xs">
                    {c.accesses.map((a) => (
                      <li key={a.id}>
                        <span className="font-medium">{a.label}</span> — {a.enabled ? STATUS[a.status] ?? a.status : "desligado"}
                        {a.lastLoginAt ? ` · último login ${formatDateTime(a.lastLoginAt, timezone)}` : ""}
                        {a.lastSyncAt ? ` · última sincronização ${formatDateTime(a.lastSyncAt, timezone)}` : " · nunca sincronizou"}
                      </li>
                    ))}
                  </ul>
                ) : null}
                {c.lastJob ? (
                  <p className="text-xs text-muted">
                    Última rodada do robô: {JOB[c.lastJob.kind] ?? c.lastJob.kind}, {JOB_STATUS[c.lastJob.status] ?? c.lastJob.status} em {formatDateTime(c.lastJob.at, timezone)}
                    {c.lastJob.message ? ` — ${c.lastJob.message}` : ""}
                  </p>
                ) : c.accesses.length ? <p className="text-xs text-muted">O robô ainda não rodou neste tribunal (últimos 30 dias).</p> : null}
                {c.problemCases.length && c.connectors.length ? (
                  <div className="overflow-x-auto">
                    <table className="w-full text-xs">
                      <thead className="text-left text-muted">
                        <tr><th className="py-1 pr-3 font-medium">Processo</th><th className="py-1 pr-3 font-medium">Última sincronização</th><th className="py-1 font-medium">Última tentativa</th></tr>
                      </thead>
                      <tbody>
                        {c.problemCases.map((p) => (
                          <tr key={p.caseId} className="border-t border-border align-top">
                            <td className="py-1.5 pr-3"><Link className="font-mono text-primary-text hover:underline" href={`/processos/${p.caseId}`}>{p.number}</Link><div className="text-muted">{p.title}</div></td>
                            <td className="py-1.5 pr-3 whitespace-nowrap">{p.lastSyncAt ? formatDateTime(p.lastSyncAt, timezone) : "nunca"}</td>
                            <td className="py-1.5">{p.lastAttempt ? <><span className={p.lastAttempt.ok ? "text-success" : "text-danger"}>{p.lastAttempt.ok ? "ok" : "falhou"}</span> em {formatDateTime(p.lastAttempt.at, timezone)} — {p.lastAttempt.reason}</> : "nunca buscado"}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                    {c.problemCases.length >= 50 ? <p className="mt-1 text-xs text-muted">Mostrando os 50 primeiros.</p> : null}
                  </div>
                ) : null}
              </div>
            </details>
          ))}
        </div>
      </CardBody>
    </Card>
  );
}
