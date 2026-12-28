"use client";
import { useEffect, useState, useTransition } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Alert } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { ConfirmAction } from "@/components/ui/confirm-action";
import { formatDateTime } from "@/lib/dates/format";
import type { LinkAccessRow, LinkCaseRow, LinkageOverview, LinkCourtRow } from "@/server/services/court-linkage.service";
import { deleteConnectionAction, enablePjeTargetAction, syncAllEprocCasesAction, syncEprocPortfolioAction, syncPjePortfolioAction, testConnectionAction, toggleConnectionAction } from "./connect-adapter-actions";
import { RecommendedPje } from "./connection-panel";
import { courtStatus, GROUP_LABEL, plainText, surfaceOf, syncModeOf, type CourtAction, type CourtEnv, type CourtGroup, type SyncMode } from "./court-status";
import { plural } from "@/lib/format/plural";

const ACCESS_STATUS: Record<string, string> = { CONNECTED: "acesso funcionando", CONNECTING: "testando o acesso", PENDING: "aguardando o teste", SYNCING: "buscando processos", NEEDS_ACTION: "precisa de correção", ERROR: "erro", DISCONNECTED: "desconectado" };
const JOB: Record<string, string> = { LOGIN_TEST: "teste de acesso", SYNC_PORTFOLIO: "importação dos processos", SYNC_CASE: "busca de processo", CHECK_UPDATES: "checagem de novidades", SYNC_NOTICES: "leitura de intimações" };
const JOB_STATUS: Record<string, string> = { QUEUED: "na fila", RUNNING: "rodando", DONE: "concluído", FAILED: "falhou", WAITING_PERSON: "esperando uma pessoa", CANCELLED: "cancelado" };
const GROUPS: CourtGroup[] = ["resolve", "progress", "ok", "djen"];
const LINK_BUTTON = "inline-flex h-9 items-center justify-center rounded-lg bg-primary px-3.5 text-sm font-medium text-primary-fg hover:bg-primary-hover";

type Result = { ok: boolean; message?: string };
type Run = (fn: () => Promise<Result>) => void;

const runSync = (accessId: string, mode: SyncMode): Promise<Result> =>
  mode === "pje-acervo" ? syncPjePortfolioAction(accessId) : mode === "eproc-import" ? syncEprocPortfolioAction(accessId) : syncAllEprocCasesAction(accessId);

function MainButton({ action, pending, run, onSee }: { action: CourtAction; pending: boolean; run: Run; onSee: () => void }) {
  if (action.kind === "configure" || action.kind === "fix") return <Link href={action.href} className={LINK_BUTTON}>{action.label}</Link>;
  if (action.kind === "see") return <Button size="sm" onClick={onSee}>{action.label}</Button>;
  const click = () => run(async () => {
    if (action.kind === "sync") return runSync(action.accessId, action.mode);
    const calls = action.kind === "enable"
      ? action.targets.map((t) => () => enablePjeTargetAction(t))
      : action.accesses.map((a) => () => toggleConnectionAction(a.id, true, surfaceOf(a.system)));
    for (const call of calls) { const res = await call(); if (!res.ok) return res; }
    return { ok: true };
  });
  return <Button size="sm" loading={pending} onClick={click}>{action.label}</Button>;
}

function AccessLine({ court, row, access, env, timezone, pending, run }: { court: string; row: LinkCourtRow; access: LinkAccessRow; env: CourtEnv; timezone: string; pending: boolean; run: Run }) {
  const router = useRouter();
  const surface = surfaceOf(access.system);
  const busy = access.enabled && ["PENDING", "CONNECTING", "SYNCING"].includes(access.status);
  const mode = access.enabled && access.status === "CONNECTED" ? syncModeOf(court, access, row.monitored) : null;
  const esaj = access.system === "esaj";
  return (
    <li className="space-y-2 rounded-lg border border-border bg-surface p-3 text-xs">
      <p>
        <span className="font-medium">{access.label}</span> · {access.enabled ? ACCESS_STATUS[access.status] ?? access.status : "desligado"}
        {access.lastLoginAt ? ` · último acesso ${formatDateTime(access.lastLoginAt, timezone)}` : ""}
        {access.lastSyncAt ? ` · última busca ${formatDateTime(access.lastSyncAt, timezone)}` : ""}
      </p>
      {access.statusMessage ? <p className="text-muted">{access.statusMessage}</p> : null}
      {!access.mine ? <p className="text-muted">Ligado por outro usuário do escritório ({access.ownerName}). Só quem ligou pode testar ou alterar.</p>
        : esaj ? <p><Link className="text-primary-text hover:underline" href="/escritorio/juridico/fontes?aba=acessos#avancado">Gerenciar em Opções avançadas</Link></p>
          : env.enabled ? (
            <div className="flex flex-wrap items-start gap-2">
              {mode ? <Button size="sm" variant="secondary" disabled={pending} onClick={() => run(() => runSync(access.id, mode))}>Buscar meus processos</Button> : null}
              {mode === "eproc-batch" && access.target === "tjsp-1g" ? <Button size="sm" variant="secondary" disabled={pending} onClick={() => run(() => syncEprocPortfolioAction(access.id))}>Importar processos do tribunal</Button> : null}
              {access.enabled ? <Button size="sm" variant="secondary" disabled={pending || busy} onClick={() => run(() => testConnectionAction(access.id, surface))}>Testar acesso</Button> : null}
              <Button size="sm" variant="ghost" disabled={pending} onClick={() => run(() => toggleConnectionAction(access.id, !access.enabled, surface))}>{access.enabled ? "Desligar" : "Religar"}</Button>
              <ConfirmAction label="Remover" confirmLabel="Sim, remover" description={access.system === "pje" ? "Desliga este tribunal. A credencial do PJe só é apagada quando você remover o último." : "Apaga as credenciais guardadas deste tribunal."} action={() => deleteConnectionAction(access.id, surface)} onDone={() => router.refresh()} />
            </div>
          ) : null}
    </li>
  );
}

function ProblemCases({ items, timezone }: { items: LinkCaseRow[]; timezone: string }) {
  return (
    <div className="space-y-2">
      <p className="text-xs font-medium">Processos com problema</p>
      <ul className="space-y-2">
        {items.map((p) => (
          <li key={p.caseId} className="rounded-lg border border-border bg-surface p-3 text-xs">
            <Link className="break-all font-mono text-primary-text hover:underline" href={`/processos/${p.caseId}`}>{p.number}</Link>
            <p className="text-muted">{p.title}</p>
            <p>Última busca com sucesso: {p.lastSyncAt ? formatDateTime(p.lastSyncAt, timezone) : "nunca"}</p>
            <p>{p.lastAttempt ? <><span className={p.lastAttempt.ok ? "text-success" : "text-danger"}>{p.lastAttempt.ok ? "Deu certo" : "Falhou"}</span> em {formatDateTime(p.lastAttempt.at, timezone)}: {p.lastAttempt.reason}</> : "Ainda não foi buscado."}</p>
          </li>
        ))}
      </ul>
      {items.length >= 50 ? <p className="text-xs text-muted">Mostrando os 50 primeiros.</p> : null}
    </div>
  );
}

function CourtCard({ row, env, timezone, hideOab }: { row: LinkCourtRow; env: CourtEnv; timezone: string; hideOab: boolean }) {
  const router = useRouter();
  const status = courtStatus(row, env);
  const [open, setOpen] = useState(false);
  const [pending, start] = useTransition();
  const [error, setError] = useState<string>();
  const run: Run = (fn) => {
    setError(undefined);
    start(async () => {
      const res = await fn();
      if (!res.ok) setError(res.message ?? "Não foi possível concluir.");
      router.refresh();
    });
  };
  return (
    <div id={row.court} className="scroll-mt-24 space-y-2 rounded-xl border border-border bg-surface p-4">
      <div className="flex items-center justify-between gap-3">
        <h3 className="min-w-0 text-base font-semibold">{row.court}</h3>
        <Badge tone={status.tone}>{status.badge}</Badge>
      </div>
      <p className="text-xs text-muted">
        {row.cases} {plural(row.cases, "processo", "processos")}
        {!env.enabled
          ? " · busca direta ainda não disponível"
          : row.connectors.length
          ? ` · ${[...new Set(row.connectors.map((c) => (c.system === "pje" ? "PJe" : "eproc")))].join(" + ")} · ${row.synced} ${plural(row.synced, "sincronizado", "sincronizados")} · ${row.failed} ${plural(row.failed, "falha", "falhas")} · ${row.never} nunca buscado(s)`
          : " · sem ligação direta"}
      </p>
      <p className="break-words text-sm">{status.text}</p>
      {error ? <Alert tone="error">{error}</Alert> : null}
      {status.action && !(hideOab && status.action.label === "Cadastrar OAB") ? <div><MainButton action={status.action} pending={pending} run={run} onSee={() => setOpen(true)} /></div> : null}
      <details open={open} onToggle={(e) => setOpen(e.currentTarget.open)} data-court-details>
        <summary className="cursor-pointer py-1 text-xs font-medium text-primary-text">Detalhes</summary>
        <div className="space-y-3 pt-2">
          <p className="text-xs"><strong>Por quê:</strong> {status.badge === "Sem fonte" ? status.text : plainText(row.diagnosis.detail)}</p>
          {row.accesses.length ? <ul className="space-y-2">{row.accesses.map((a) => <AccessLine key={a.id} court={row.court} row={row} access={a} env={env} timezone={timezone} pending={pending} run={run} />)}</ul> : null}
          {row.lastJob ? (
            <p className="break-words text-xs text-muted">
              Última rodada: {JOB[row.lastJob.kind] ?? row.lastJob.kind}, {JOB_STATUS[row.lastJob.status] ?? row.lastJob.status} em {formatDateTime(row.lastJob.at, timezone)}
              {row.lastJob.message ? `: ${row.lastJob.message}` : ""}
            </p>
          ) : null}
          {row.problemCases.length && row.connectors.length ? <ProblemCases items={row.problemCases} timezone={timezone} /> : null}
          {row.connectors.length && env.enabled ? (
            <p className="text-xs">
              <Link className="text-primary-text hover:underline" href={`/escritorio/juridico/fontes?aba=acessos&tribunal=${row.court}`}>
                {row.accesses.length ? "Ligar outro grau, ver registro técnico e relatórios" : "Ver opções de acesso"}
              </Link>
            </p>
          ) : null}
        </div>
      </details>
    </div>
  );
}

/** Aba "Meus tribunais": um cartão por tribunal, com um estado e um botão principal. */
export function LinkagePanel({ data, env, timezone }: { data: LinkageOverview; env: CourtEnv; timezone: string }) {
  const router = useRouter();
  const rows = data.courts.map((row) => ({ row, group: courtStatus(row, env).group }));
  const inProgress = rows.some((r) => r.group === "progress");
  // a OAB é uma só e vale para todos: com vários tribunais pedindo, um botão só no topo
  const needOab = data.courts.filter((row) => courtStatus(row, env).action?.label === "Cadastrar OAB").length;
  const t = data.totals;

  useEffect(() => {
    if (!inProgress) return;
    const t = setInterval(() => router.refresh(), 5000);
    return () => clearInterval(t);
  }, [inProgress, router]);

  // o tribunal do endereço (#TRT2) abre sozinho, mesmo dentro de um grupo recolhido
  useEffect(() => {
    const openHash = () => {
      const card = document.getElementById(decodeURIComponent(window.location.hash.slice(1)));
      if (!card) return;
      for (let el: HTMLElement | null = card; el; el = el.parentElement) if (el instanceof HTMLDetailsElement) el.open = true;
      const details = card.querySelector<HTMLDetailsElement>("details[data-court-details]");
      if (details) details.open = true;
      card.scrollIntoView({ block: "start" });
    };
    openHash();
    window.addEventListener("hashchange", openHash);
    return () => window.removeEventListener("hashchange", openHash);
  }, []);

  return (
    <div className="space-y-5 text-sm" data-testid="linkage-panel">
      {data.workerStalled ? <Alert tone="error">A busca automática está parada: há trabalho na fila há mais de 15 minutos. Avise o suporte.</Alert> : null}
      {env.enabled ? (
        <p className="text-xs text-muted" data-testid="linkage-summary">
          {t.cases} {plural(t.cases, "processo ativo", "processos ativos")}, {t.covered} em tribunal com ligação direta: <span className="text-success">{t.synced} {plural(t.synced, "sincronizado", "sincronizados")}</span>
          {t.failed ? <>, <span className="text-danger">{t.failed} com falha</span></> : null}
          {t.never ? <>, <span className="text-warning">{t.never} nunca buscado(s)</span></> : null}
          {t.withoutConnector ? `; ${t.withoutConnector} em tribunal sem ligação direta${env.hasDjen && !data.courts.some((c) => !c.connectors.length && env.uncovered[c.court]) ? " (só pelo Diário)" : ""}` : ""}.
        </p>
      ) : (
        <p className="text-xs text-muted" data-testid="linkage-summary">
          {t.cases} {plural(t.cases, "processo ativo", "processos ativos")}. Busca direta ainda não disponível. Hoje os avisos chegam pelo Diário{env.hasDjen ? "" : " (cadastre a OAB)"}.
        </p>
      )}
      {needOab > 1 ? <div className="flex flex-wrap items-center gap-3"><Link href="/integracoes" className={LINK_BUTTON}>Cadastrar OAB</Link><p className="text-xs text-muted">Um cadastro só resolve os {needOab} tribunais abaixo.</p></div> : null}
      {env.enabled && env.hasPjeIdentity ? <RecommendedPje onDone={() => router.refresh()} /> : null}
      {!rows.length ? <p className="text-muted">Nenhum processo com número CNJ e nenhum tribunal ligado. Cadastre um processo para começar.</p> : null}
      {GROUPS.map((group) => {
        const list = rows.filter((r) => r.group === group);
        if (!list.length) return null;
        const cards = <div className="grid gap-3 md:grid-cols-2">{list.map(({ row }) => <CourtCard key={row.court} row={row} env={env} timezone={timezone} hideOab={needOab > 1} />)}</div>;
        const title = <>{GROUP_LABEL[group]} <span className="font-normal text-muted">({list.length})</span></>;
        // recolhido só quando há outro grupo para mostrar; sozinho, a aba pareceria vazia
        return group === "djen" && list.length < rows.length
          ? <details key={group}><summary className="mb-3 cursor-pointer text-sm font-semibold">{title}</summary>{cards}</details>
          : <section key={group}><h2 className="mb-3 text-sm font-semibold">{title}</h2>{cards}</section>;
      })}
    </div>
  );
}
