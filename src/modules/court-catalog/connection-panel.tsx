"use client";
import { useCallback, useEffect, useRef, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Alert } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardBody, CardHeader } from "@/components/ui/card";
import { ConfirmAction } from "@/components/ui/confirm-action";
import { Plug, CheckCircle2, Clock, AlertTriangle, XCircle, Plus, KeyRound } from "lucide-react";
import { listAvailableTargetsAction, listConnectionsAction, listPortalCertificatesAction, type AvailableTarget, type ConnectionInfo } from "./connection-actions";
import { testConnectionAction, toggleConnectionAction, deleteConnectionAction, syncEprocPortfolioAction, syncAllEprocCasesAction, syncPjePortfolioAction, getPjeIdentityAction, enablePjeTargetAction, enableEsajAction, recommendedPjeTargetsAction, enableRecommendedPjeAction } from "./connect-adapter-actions";
import type { PjeIdentitySummary } from "@/server/services/portal-access.service";
import { EPROC_CASE_SYNC_COURTS } from "@/lib/robots/eproc/targets";
import { ConnectAdapterForm } from "./connect-form";
import { PortalCertificateUpload } from "./portal-certificate-upload";
import { RevokeCertificateButton } from "@/modules/certificates/certificate-ui";
import { plural } from "@/lib/format/plural";
import { MAX_ATTEMPTS } from "@/lib/robots/pje/outcome";
import { isWaitingRetry } from "./court-status";

function statusBadge(status: string | null, enabled: boolean, failureCount = 0, message: string | null = null) {
  if (!enabled) return <Badge tone="neutral">Desligado</Badge>;
  // rodada parcial também soma tentativas, mas parte foi lida: não é falha total
  if (status === "CONNECTED" && failureCount >= MAX_ATTEMPTS && /rodada ficou parcial|^Checagem parcial/.test(message ?? "")) return <Badge tone="warning">Leitura incompleta</Badge>;
  if (status === "CONNECTED" && failureCount >= MAX_ATTEMPTS) return <Badge tone="warning">Últimas tentativas falharam</Badge>;
  if (status === "CONNECTING" && isWaitingRetry(message)) return <Badge tone="info">Aguardando nova tentativa</Badge>;
  switch (status) {
    case "CONNECTED": return <Badge tone="success">Acesso funcionando</Badge>;
    case "PENDING":
    case "CONNECTING": return <Badge tone="info">Testando o acesso…</Badge>;
    case "SYNCING": return <Badge tone="info">Buscando processos…</Badge>;
    case "NEEDS_ACTION": return <Badge tone="warning">Ação necessária</Badge>;
    default: return <Badge tone="danger">Erro</Badge>;
  }
}

function statusIcon(status: string | null, enabled: boolean) {
  if (!enabled) return <XCircle className="h-4 w-4 text-muted" />;
  switch (status) {
    case "CONNECTED": return <CheckCircle2 className="h-4 w-4 text-success" />;
    case "PENDING":
    case "CONNECTING": return <Clock className="h-4 w-4 text-info" />;
    case "SYNCING": return <Clock className="h-4 w-4 text-info" />;
    case "NEEDS_ACTION": return <AlertTriangle className="h-4 w-4 text-warning" />;
    default: return <XCircle className="h-4 w-4 text-danger" />;
  }
}

const BUSY = new Set(["PENDING", "CONNECTING", "SYNCING"]);

function ConnectionRow({ target, conn, pilotEnabled, timezone, onUpdate, onChange }: { target: AvailableTarget; conn: ConnectionInfo; pilotEnabled: boolean; timezone: string; onUpdate: () => void; onChange: () => void }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [error, setError] = useState<string>();
  const working = conn.enabled && BUSY.has(conn.status ?? "");
  const [terminalOpen, setTerminalOpen] = useState(false);
  const canBatch = target.adapterKey === "eproc-portal" && EPROC_CASE_SYNC_COURTS.has(target.courtCode);
  const terminalRef = useRef<HTMLPreElement>(null);
  const surface = target.adapterKey === "eproc-portal" ? "evolution-eproc" : "evolution";

  useEffect(() => {
    if ((working || terminalOpen) && terminalRef.current) terminalRef.current.scrollTop = terminalRef.current.scrollHeight;
  }, [working, terminalOpen, conn.terminalEvents.length]);

  const act = (fn: () => Promise<{ ok: boolean; message?: string }>) => {
    setError(undefined);
    start(async () => {
      const res = await fn();
      if (!res.ok) setError(res.message);
      else { router.refresh(); onChange(); }
    });
  };

  return (
    <div className="space-y-2 py-3 first:pt-0 last:pb-0">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-3">
          {statusIcon(conn.status, conn.enabled)}
          <div className="min-w-0">
            <p className="text-sm font-medium">{target.courtCode} · {target.degreeLabel}</p>
            <p className="text-xs text-muted">{target.courtName} · {target.adapterLabel}</p>
          </div>
        </div>
        {statusBadge(conn.status, conn.enabled, conn.failureCount, conn.statusMessage)}
      </div>
      {error ? <Alert tone="error">{error}</Alert> : null}
      {conn.statusMessage && <p className="max-w-3xl text-xs text-muted">{conn.statusMessage}</p>}
      <details
        open={terminalOpen}
        onToggle={(event) => setTerminalOpen(event.currentTarget.open)}
        className="overflow-hidden rounded-lg border border-slate-700 bg-[#0b1020] text-slate-100"
      >
        <summary className="flex cursor-pointer items-center justify-between gap-3 px-3 py-2 font-mono text-xs">
          <span>Registro técnico · {target.courtCode}</span>
          <span className={working ? "text-emerald-300" : "text-slate-400"}>{working ? "AO VIVO" : `${conn.terminalEvents.length} ${plural(conn.terminalEvents.length, "evento", "eventos")}`}</span>
        </summary>
        <pre
          ref={terminalRef}
          role="log"
          aria-live="polite"
          aria-relevant="additions text"
          className="max-h-64 overflow-auto border-t border-slate-700 px-3 py-2 font-mono text-[11px] leading-5"
        >
          {conn.terminalEvents.length ? conn.terminalEvents.map((event, index) => (
            <span key={`${event.at}-${index}`} className={`block ${event.level === "SUCCESS" ? "text-emerald-300" : event.level === "WARN" ? "text-amber-300" : event.level === "ERROR" ? "text-rose-300" : "text-slate-200"}`}>
              <span className="text-slate-500">[{new Date(event.at).toLocaleTimeString("pt-BR", { hour12: false, timeZone: timezone })}]</span> {event.message}
            </span>
          )) : <span className="text-slate-400">Aguardando a primeira tentativa de login…</span>}
        </pre>
        <p className="border-t border-slate-700 px-3 py-1.5 text-[10px] text-slate-400">Senhas, códigos do autenticador e dados privados do certificado nunca são exibidos aqui.</p>
      </details>
      {conn.eprocReports?.map(({ label, rows, truncated }) => (
        <details key={label} className="rounded-lg border p-3 text-sm">
          <summary className="cursor-pointer font-medium">{label} · {rows.length} registros lidos</summary>
          {truncated && <p className="mt-2 text-xs text-muted">Exibindo os primeiros 200 registros desta página.</p>}
          {rows.length > 0 && <div className="mt-2 overflow-auto">
            <table className="w-full text-left text-xs">
              <thead><tr><th scope="col">Processo</th><th scope="col">Evento</th><th scope="col">Data e hora</th></tr></thead>
              <tbody>
                {rows.map((row, index) => <tr key={`${row.processNumber}-${index}`} className="border-t">
                  <td className="whitespace-nowrap px-2 py-1">{row.processNumber}</td>
                  <td className="px-2 py-1">{row.event ?? "—"}</td>
                  <td className="whitespace-nowrap px-2 py-1">{row.eventDate ?? "—"}</td>
                </tr>)}
              </tbody>
            </table>
          </div>}
        </details>
      ))}
      {pilotEnabled && target.adapterKey === "eproc-portal" && target.targetKey === "tjsp-1g" && (
        <p className={`max-w-3xl rounded-md border px-3 py-2 text-xs ${conn.status === "CONNECTED" ? "border-success/40 text-success" : "text-muted"}`} role="status">
          {conn.status === "CONNECTED"
            ? "O tribunal aceitou o acesso. Agora use “Importar processos do tribunal” e depois “Buscar meus processos” (repita para continuar trazendo anexos antigos). Para um processo só, use “Sincronizar TJSP/eproc” dentro dele."
            : conn.status === "SYNCING"
              ? "Buscando os processos… o andamento aparece no registro técnico."
              : "Primeiro o acesso precisa funcionar. Quando aparecer “Acesso funcionando”, o botão de importar é liberado."}
        </p>
      )}
      {pilotEnabled && target.adapterKey === "pje-portal" && /^trt\d{1,2}-[12]g$/.test(target.targetKey ?? "") && conn.status === "CONNECTED" && (
        <p className="max-w-3xl rounded-md border px-3 py-2 text-xs text-muted" role="status">
          Traz os processos ativos e arquivados do PJe para os processos do LegalOS (vincula pelo número CNJ os que já existem) e traz movimentações, partes, valor da causa e documentos. Depois disso o LegalOS atualiza sozinho. Documentos de intimação em aberto não são abertos, para não registrar ciência.
        </p>
      )}
      <div className="flex flex-wrap items-start gap-2">
        {pilotEnabled && <>
          <Button size="sm" variant="secondary" disabled={pending} onClick={onUpdate}>Atualizar certificado e autenticador</Button>
          {target.adapterKey === "eproc-portal" && target.targetKey === "tjsp-1g" && conn.status === "CONNECTED" && (
            <Button size="sm" variant="primary" loading={pending} disabled={pending} onClick={() => act(() => syncEprocPortfolioAction(conn.id!))}>
              Importar processos do tribunal
            </Button>
          )}
          {canBatch && conn.status === "CONNECTED" && (
            <Button size="sm" variant="secondary" loading={pending} disabled={pending || working} onClick={() => act(() => syncAllEprocCasesAction(conn.id!))}>
              Buscar meus processos
            </Button>
          )}
          {target.adapterKey === "pje-portal" && /^trt\d{1,2}-[12]g$/.test(target.targetKey ?? "") && conn.status === "CONNECTED" && (
            <Button size="sm" variant="primary" loading={pending} disabled={pending || working} onClick={() => act(() => syncPjePortfolioAction(conn.id!))}>
              Buscar meus processos
            </Button>
          )}
          <Button
            size="sm"
            variant="secondary"
            loading={pending}
            disabled={!conn.enabled || working}
            onClick={() => act(() => testConnectionAction(conn.id!, surface))}
          >
            {target.targetKey === "tjmg-1g" && target.adapterKey === "eproc-portal" ? "Ler relatórios do eproc" : "Testar acesso"}
          </Button>
          <Button
            size="sm"
            variant="ghost"
            disabled={pending}
            onClick={() => act(() => toggleConnectionAction(conn.id!, !conn.enabled, surface))}
          >
            {conn.enabled ? "Desligar" : "Ligar"}
          </Button>
        </>}
        <ConfirmAction
          label="Remover"
          confirmLabel="Sim, remover"
          description={target.adapterKey === "pje-portal" ? "Desliga este tribunal. A credencial do PJe continua valendo para os outros tribunais e só é apagada quando você remover o último." : "Apaga as credenciais guardadas. Você pode cadastrar de novo quando quiser."}
          action={() => deleteConnectionAction(conn.id!, surface)}
          onDone={() => { router.refresh(); onChange(); }}
        />
      </div>
    </div>
  );
}

const ESAJ_STATUS: Record<string, { label: string; tone: "success" | "info" | "warning" | "neutral" }> = {
  CONNECTED: { label: "acesso funcionando", tone: "success" },
  CONNECTING: { label: "na fila", tone: "info" },
  PENDING: { label: "na fila", tone: "info" },
  NEEDS_ACTION: { label: "com pendência", tone: "warning" },
  ERROR: { label: "falhou", tone: "warning" },
};

function EsajRow({ esaj, hasCertificate, onDone }: { esaj: PjeIdentitySummary["esaj"]; hasCertificate: boolean; onDone: () => void }) {
  const [pending, start] = useTransition();
  const [error, setError] = useState<string>();
  const [confirming, setConfirming] = useState(false);
  const st = esaj ? (!esaj.enabled ? { label: "desligado", tone: "neutral" as const } : ESAJ_STATUS[esaj.status] ?? { label: esaj.status, tone: "neutral" as const }) : null;
  const run = (fn: () => Promise<{ ok: boolean; message?: string }>) => {
    setError(undefined);
    start(async () => {
      const res = await fn();
      setConfirming(false);
      if (!res.ok) setError(res.message); else onDone();
    });
  };
  return (
    <div className="space-y-2 text-sm">
      <p className="font-medium">TJSP · e-SAJ {st && <Badge tone={st.tone}>{st.label}</Badge>}</p>
      <p className="text-xs text-muted">O TJSP usa o eproc; o e-SAJ não é o caminho para buscar processos. Aqui o robô só testa o acesso e não abre intimações.</p>
      {esaj?.statusMessage ? <p className="text-xs text-muted">{esaj.statusMessage}</p> : null}
      <Alert tone="warning">Ligar ou testar o e-SAJ faz um login real no tribunal, com o certificado desta credencial.</Alert>
      {error ? <Alert tone="error">{error}</Alert> : null}
      <div className="flex flex-wrap items-start gap-2">
        {confirming ? (
          <>
            <Button size="sm" loading={pending} onClick={() => run(() => enableEsajAction())}>Sim, fazer login no TJSP</Button>
            <Button size="sm" variant="ghost" disabled={pending} onClick={() => setConfirming(false)}>Cancelar</Button>
          </>
        ) : (
          <Button size="sm" variant="secondary" disabled={pending || !hasCertificate} onClick={() => setConfirming(true)}>{esaj ? "Testar acesso" : "Ligar e-SAJ"}</Button>
        )}
        {esaj ? (
          <>
            <Button size="sm" variant="ghost" disabled={pending} onClick={() => run(() => toggleConnectionAction(esaj.id, !esaj.enabled, "evolution"))}>{esaj.enabled ? "Desligar" : "Religar"}</Button>
            <ConfirmAction label="Remover" confirmLabel="Sim, remover" description="Remove o acesso ao e-SAJ. A credencial do PJe só é apagada se nenhum outro tribunal a usar." action={() => deleteConnectionAction(esaj.id, "evolution")} onDone={onDone} />
          </>
        ) : null}
      </div>
    </div>
  );
}

export function RecommendedPje({ onDone }: { onDone: () => void }) {
  const [items, setItems] = useState<{ key: string; label: string; court: string; cases: number }[] | null>(null);
  const [pending, start] = useTransition();
  const [msg, setMsg] = useState<{ tone: "success" | "error"; text: string }>();
  useEffect(() => { recommendedPjeTargetsAction().then((r) => setItems(r.ok && r.data ? r.data : [])).catch(() => setItems([])); }, []);
  // o resultado continua na tela depois que a lista esvazia (senão o que falhou nunca aparece)
  if (!items?.length) return msg ? <Alert tone={msg.tone}>{msg.text}</Alert> : null;
  const courts = [...new Set(items.map((i) => i.court))];
  return (
    <div className="space-y-2 rounded-md border border-primary/30 bg-info-bg p-3 text-sm" data-testid="pje-recommended">
      <p className="font-medium">Tribunais PJe onde o escritório tem processos e que você ainda não ligou</p>
      <ul className="text-xs text-muted">
        {courts.map((c) => { const its = items.filter((i) => i.court === c); return <li key={c}>{c}: {its[0]!.cases} {plural(its[0]!.cases, "processo", "processos")}, {its.map((i) => i.label.replace(/^\S+ · /, "")).join(" e ")}</li>; })}
      </ul>
      <Button size="sm" loading={pending} onClick={() => start(async () => {
        const r = await enableRecommendedPjeAction();
        if (!r.ok) { setMsg({ tone: "error", text: r.message ?? "Não foi possível ligar." }); return; }
        const f = r.data?.failed ?? [];
        setMsg({ tone: f.length ? "error" : "success", text: `${r.data?.enabled ?? 0} ${plural(r.data?.enabled ?? 0, "acesso ligado", "acessos ligados")} e na fila do teste.${f.length ? ` Não ligou: ${f.map((x) => `${x.key} (${x.message})`).join("; ")}` : ""}` });
        setItems([]);
        onDone();
      })}>Ligar todos os tribunais onde tenho processos ({items.length})</Button>
      <p className="text-xs text-muted">Usa a sua credencial do PJe; cada tribunal faz um teste de acesso (login real) antes de buscar processos.</p>
      {msg ? <Alert tone={msg.tone}>{msg.text}</Alert> : null}
    </div>
  );
}

function PjeIdentityCard({ identity, timezone, onUpdate, onReload }: { identity: PjeIdentitySummary; timezone: string; onUpdate: () => void; onReload: () => void }) {
  const t = identity.tribunals;
  return (
    <Card>
      <CardHeader title="Acesso ao PJe (um só para todos os PJe)" description="Cadastrado uma vez: o PJe tem um login nacional e um autenticador só." />
      <CardBody className="space-y-3">
        <div className="flex items-start gap-3">
          <KeyRound className="mt-0.5 h-4 w-4 text-muted" />
          <div className="space-y-1 text-sm">
            <p>{identity.certificateLabel ? `Certificado: ${identity.certificateLabel}` : identity.hasCertificate ? "Certificado digital cadastrado" : "Sem certificado"}{identity.documentHint ? ` · ${identity.documentHint}` : ""}</p>
            <p className="text-muted">{identity.hasOtp ? "Autenticador (2º fator) cadastrado" : "Sem autenticador cadastrado"}{identity.updatedAt ? ` · atualizada em ${new Date(identity.updatedAt).toLocaleDateString("pt-BR", { timeZone: timezone })}` : ""}</p>
          </div>
        </div>
        <div className="flex flex-wrap gap-2" role="status">
          <Badge tone="neutral">{t.total} {plural(t.total, "tribunal ligado", "tribunais ligados")}</Badge>
          {t.connected > 0 && <Badge tone="success">{t.connected} funcionando</Badge>}
          {t.working > 0 && <Badge tone="info">{t.working} na fila</Badge>}
          {t.needsAction > 0 && <Badge tone="warning">{t.needsAction} com pendência</Badge>}
        </div>
        <RecommendedPje onDone={onReload} />
        <Button size="sm" variant="secondary" onClick={onUpdate}>Trocar certificado ou autenticador</Button>
      </CardBody>
    </Card>
  );
}

function EnableTargetButton({ targetKey, onDone }: { targetKey: string; onDone: () => void }) {
  const [pending, start] = useTransition();
  const [error, setError] = useState<string>();
  return (
    <div className="flex flex-col items-end gap-1">
      <Button size="sm" variant="primary" loading={pending} disabled={pending} onClick={() => { setError(undefined); start(async () => { const res = await enablePjeTargetAction(targetKey); if (!res.ok) setError(res.message); else onDone(); }); }}>
        Ligar
      </Button>
      {error && <span role="alert" className="max-w-xs text-right text-xs text-danger">{error}</span>}
    </div>
  );
}

const TARGET_ID = (t: { adapterKey: string; targetKey: string }) => `${t.adapterKey}:${t.targetKey}`;

/** `certificateIds` vem do servidor: quando muda (certificado revogado), a lista é lida de novo. */
export function ConnectionPanel({ timezone, court, edit, certificateIds }: { timezone: string; court?: string; edit?: string; certificateIds?: string }) {
  const [targets, setTargets] = useState<AvailableTarget[]>([]);
  const [pilotEnabled, setPilotEnabled] = useState(false);
  const [connections, setConnections] = useState<ConnectionInfo[]>([]);
  const [certificates, setCertificates] = useState<{ id: string; label: string }[]>([]);
  const [loading, setLoading] = useState(true);
  const [loaded, setLoaded] = useState(false);
  const [error, setError] = useState<string>();
  const [identity, setIdentity] = useState<PjeIdentitySummary | null>(null);
  const [uploading, setUploading] = useState(false);
  const [saved, setSaved] = useState(false);
  // formulário aberto: um tribunal da lista (`court`), um acesso (`edit`) ou todos os disponíveis
  const [form, setForm] = useState<{ court?: string; edit?: string } | null>(edit ? { edit } : court ? { court } : null);
  const formRef = useRef<HTMLDivElement>(null);

  const reload = useCallback(() => {
    Promise.all([listAvailableTargetsAction(), listConnectionsAction(), listPortalCertificatesAction(), getPjeIdentityAction()])
      .then(([tRes, cRes, certRes, idRes]) => {
        if (tRes.ok && tRes.data) {
          setTargets(tRes.data.targets);
          setPilotEnabled(tRes.data.pilotEnabled);
        }
        if (cRes.ok && cRes.data) setConnections(cRes.data.connections);
        if (certRes.ok && certRes.data) setCertificates(certRes.data.certificates);
        const pilotOff = tRes.ok && !tRes.data?.pilotEnabled;
        // com a ligação direta desligada, a credencial do PJe é recusada de propósito
        const failed = [tRes, cRes, ...(pilotOff ? [] : [certRes, idRes])].find((r) => !r.ok);
        if (idRes.ok) setIdentity(idRes.data ?? null);
        setError(failed ? failed.message ?? "Não foi possível carregar os dados de acesso." : undefined);
        if (!failed) setLoaded(true);
      })
      .catch(() => setError("Não foi possível carregar os dados de acesso."))
      .finally(() => setLoading(false));
  }, []);

  useEffect(() => { reload(); }, [reload, certificateIds]);

  useEffect(() => {
    const busy = connections.some((c) => c.hasConnection && c.enabled && BUSY.has(c.status ?? "")) || Boolean(identity?.esaj?.enabled && BUSY.has(identity.esaj.status));
    if (!busy) return;
    const t = setInterval(() => { reload(); }, 4000);
    return () => clearInterval(t);
  }, [connections, identity, reload]);

  // o formulário abre longe do botão clicado (principalmente no celular): rola até ele e dá o foco
  useEffect(() => {
    if (!form || loading) return;
    formRef.current?.scrollIntoView({ block: "start", behavior: "smooth" });
    formRef.current?.focus({ preventScroll: true });
  }, [form, loading]);

  useEffect(() => {
    if (loading || window.location.hash !== "#avancado") return;
    const el = document.getElementById("avancado");
    if (el instanceof HTMLDetailsElement) { el.open = true; el.scrollIntoView({ block: "start" }); }
  }, [loading]);

  const openForm = (next: { court?: string; edit?: string }) => { setSaved(false); setForm(next); };

  if (loading) {
    return (
      <Card>
        <CardBody>
          <p className="text-sm text-muted">Carregando seus tribunais…</p>
        </CardBody>
      </Card>
    );
  }

  const retry = error ? (
    <div className="space-y-2">
      <Alert tone="error">{error}</Alert>
      <Button size="sm" variant="secondary" onClick={reload}>Tentar de novo</Button>
    </div>
  ) : null;
  // sem a primeira carga completa não mostra estado vazio (pareceria que nada foi cadastrado)
  if (!loaded && retry) return retry;

  const getConnection = (targetKey: string, adapterKey: string) =>
    connections.find((c) => c.targetKey === targetKey && c.adapterKey === adapterKey);
  const connected = targets.filter((t) => getConnection(t.targetKey, t.adapterKey)?.hasConnection);
  const available = targets.filter((t) => pilotEnabled && !getConnection(t.targetKey, t.adapterKey)?.hasConnection);
  const pje = connected.filter((t) => t.adapterKey === "pje-portal");
  const eproc = connected.filter((t) => t.adapterKey !== "pje-portal");

  const formTargets = !form ? [] : form.edit ? targets.filter((t) => TARGET_ID(t) === form.edit)
    : form.court ? available.filter((t) => t.courtCode === form.court) : available;

  const row = (t: AvailableTarget) => (
    <ConnectionRow
      key={TARGET_ID(t)}
      target={t}
      conn={getConnection(t.targetKey, t.adapterKey)!}
      pilotEnabled={pilotEnabled}
      timezone={timezone}
      onChange={reload}
      onUpdate={() => openForm({ edit: TARGET_ID(t) })}
    />
  );

  return (
    <div className="space-y-6">
      {retry}
      {saved ? <Alert tone="success">Salvo. Estamos testando o acesso; acompanhe em <a className="font-medium underline" href="/escritorio/juridico/fontes?aba=tribunais">Meus tribunais</a>.</Alert> : null}
      {!pilotEnabled && (
        <Card>
          <CardBody>
            <p className="text-sm font-medium">Ligação direta com tribunais ainda não liberada</p>
            <p className="mt-1 text-sm text-muted">O seu escritório ainda não pode guardar acessos a tribunais. O Diário de Justiça já funciona.</p>
          </CardBody>
        </Card>
      )}

      {/* sem liberação o servidor recusa o envio: não oferecer o formulário */}
      {pilotEnabled && (
        <Card>
          <CardHeader title="Certificados" description="Certificado digital A1 (arquivo .pfx ou .p12). Token ou cartão (A3) não funciona." />
          <CardBody className="space-y-3">
            {certificates.length ? (
              <>
                <ul className="space-y-1 text-sm">
                  {certificates.map((c) => <li key={c.id} className="flex flex-wrap items-center gap-2"><KeyRound className="h-4 w-4 shrink-0 text-muted" /><span className="min-w-0 flex-1 break-words">{c.label}</span><RevokeCertificateButton id={c.id} surface="portal" /></li>)}
                </ul>
                {uploading ? (
                  <>
                    <PortalCertificateUpload title="Enviar outro certificado" onDone={reload} />
                    <Button size="sm" variant="ghost" onClick={() => setUploading(false)}>Fechar</Button>
                  </>
                ) : <Button size="sm" variant="secondary" onClick={() => setUploading(true)}>Enviar outro certificado</Button>}
              </>
            ) : <PortalCertificateUpload onDone={reload} />}
          </CardBody>
        </Card>
      )}

      {pilotEnabled && identity?.exists && (
        <PjeIdentityCard
          identity={identity}
          timezone={timezone}
          onReload={reload}
          onUpdate={() => openForm(pje[0] ? { edit: TARGET_ID(pje[0]) } : {})}
        />
      )}

      {form && pilotEnabled && (
        <div ref={formRef} tabIndex={-1} className="scroll-mt-24 outline-none">
          <Card>
            <CardHeader title={form.edit ? "Atualizar acesso ao tribunal" : form.court ? `Ligar ${form.court}` : "Ligar um tribunal"} description="Selecione o certificado A1. A chave do autenticador é obrigatória no eproc; no PJe, só se a sua conta pedir código." />
            <CardBody>
              {formTargets.length ? (
                <ConnectAdapterForm
                  key={form.edit ?? form.court ?? "todos"}
                  targets={formTargets}
                  certificates={certificates}
                  onCancel={() => setForm(null)}
                  onDone={() => { setForm(null); setSaved(true); reload(); }}
                />
              ) : (
                <div className="space-y-2 text-sm">
                  <p className="text-muted">{form.court && connected.some((t) => t.courtCode === form.court) ? `Os acessos de ${form.court} já estão cadastrados abaixo.` : "Não há outro acesso para ligar aqui."}</p>
                  <Button size="sm" variant="ghost" onClick={() => setForm(null)}>Fechar</Button>
                </div>
              )}
            </CardBody>
          </Card>
        </div>
      )}

      {pje.length > 0 && (
        <Card>
          <CardHeader title="Meus acessos PJe" description={`${pje.length} ${plural(pje.length, "acesso cadastrado", "acessos cadastrados")}`} />
          <CardBody className="divide-y divide-border">{pje.map(row)}</CardBody>
        </Card>
      )}
      {eproc.length > 0 && (
        <Card>
          <CardHeader title="Meus acessos eproc (um por tribunal)" description={`${eproc.length} ${plural(eproc.length, "acesso cadastrado", "acessos cadastrados")}`} />
          <CardBody className="divide-y divide-border">{eproc.map(row)}</CardBody>
        </Card>
      )}

      {available.length > 0 && (
        <Card>
          <CardHeader
            title="Ligar um tribunal que não está na minha lista"
            description={identity?.exists ? "Os tribunais PJe ligam com um clique usando a sua credencial do PJe. O eproc tem login próprio." : "A chave do autenticador é obrigatória no eproc; no PJe, só se a conta pedir código. Depois do primeiro PJe, os outros ligam com um clique."}
          />
          <CardBody className="space-y-4">
            <Button variant="secondary" onClick={() => openForm({})}>
              <Plus className="mr-1.5 h-4 w-4" />
              Escolher tribunal
            </Button>
            {identity?.exists ? (
              <details>
                <summary className="cursor-pointer text-sm font-medium">Ligar PJe com um clique</summary>
                <div className="mt-2 divide-y divide-border">
                  {available.filter((t) => t.adapterKey === "pje-portal").map((t) => (
                    <div key={TARGET_ID(t)} className="flex flex-wrap items-center justify-between gap-2 py-3">
                      <div className="flex min-w-0 items-center gap-3">
                        <Plug className="h-4 w-4 shrink-0 text-muted" />
                        <div className="min-w-0">
                          <p className="text-sm font-medium">{t.courtCode} · {t.degreeLabel}</p>
                          <p className="text-xs text-muted">{t.courtName} · {t.engineLabel ?? t.adapterLabel}</p>
                        </div>
                      </div>
                      <EnableTargetButton targetKey={t.targetKey} onDone={reload} />
                    </div>
                  ))}
                </div>
              </details>
            ) : null}
          </CardBody>
        </Card>
      )}

      {pilotEnabled && identity?.exists ? (
        <details id="avancado" className="scroll-mt-24 rounded-xl border border-border bg-surface">
          <summary className="cursor-pointer px-5 py-4 text-sm font-semibold">Opções avançadas</summary>
          <div className="border-t border-border p-5">
            <EsajRow esaj={identity.esaj} hasCertificate={identity.hasCertificate} onDone={reload} />
          </div>
        </details>
      ) : null}

      <div className="space-y-1 rounded-xl border border-dashed border-border p-3 text-xs text-muted">
        <p>Entrar com sucesso confirma só o acesso. A busca de processos depende do tribunal.</p>
        <p>Aqui aparecem só os seus acessos; os dos colegas estão em Meus tribunais. O certificado e o autenticador ficam guardados cifrados.</p>
      </div>
    </div>
  );
}
