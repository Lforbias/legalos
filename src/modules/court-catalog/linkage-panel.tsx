import Link from "next/link";
import { Alert } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { formatDateTime } from "@/lib/dates/format";
import type { LinkageOverview, LinkTone } from "@/server/services/court-linkage.service";

const TONE: Record<LinkTone, "success" | "warning" | "danger" | "neutral"> = { ok: "success", warning: "warning", error: "danger", neutral: "neutral" };
const STATUS: Record<string, string> = { CONNECTED: "login validado", CONNECTING: "validando login", PENDING: "aguardando validação", QUEUED: "na fila", FAILED: "login falhou", ERROR: "erro", DISCONNECTED: "desconectado" };
const JOB: Record<string, string> = { LOGIN_TEST: "teste de login", SYNC_PORTFOLIO: "leitura do acervo", SYNC_CASE: "sincronização de processo", CHECK_UPDATES: "checagem de novidades", SYNC_NOTICES: "leitura de intimações" };
const JOB_STATUS: Record<string, string> = { QUEUED: "na fila", RUNNING: "rodando", DONE: "concluído", FAILED: "falhou", WAITING_PERSON: "esperando uma pessoa", CANCELLED: "cancelado" };

const ORDER: Record<LinkTone, number> = { error: 0, warning: 1, ok: 2, neutral: 3 };

export function LinkagePanel({ data, timezone }: { data: LinkageOverview; timezone: string }) {
  const t = data.totals;
  const courts = [...data.courts].sort((a, b) => ORDER[a.diagnosis.tone] - ORDER[b.diagnosis.tone] || b.cases - a.cases);
  return (
    <div className="space-y-4 text-sm" data-testid="linkage-panel">
      <p className="text-xs text-muted">
        {t.cases} processo(s) ativo(s), {t.covered} em tribunal com robô: <span className="text-success">{t.synced} sincronizado(s)</span>
        {t.failed ? <>, <span className="text-danger">{t.failed} com falha</span></> : null}
        {t.never ? <>, <span className="text-warning">{t.never} nunca buscado(s)</span></> : null}
        {t.withoutConnector ? `; ${t.withoutConnector} só pelo Diário (tribunal sem robô)` : ""}. Clique num tribunal para ver o motivo e os processos.
      </p>
      {data.workerStalled ? <Alert tone="error">Há trabalho do robô parado na fila há mais de 15 minutos. O serviço do robô no servidor pode estar parado: nenhum tribunal será atualizado até ele voltar.</Alert> : null}
      {!courts.length ? <p className="text-muted">Nenhum processo com número CNJ e nenhum tribunal ligado.</p> : null}
        <div className="divide-y divide-border rounded-lg border border-border">
          {courts.map((c) => (
            <details key={c.court} id={c.court} className="group scroll-mt-24" open={c.diagnosis.tone === "error"}>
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
    </div>
  );
}
