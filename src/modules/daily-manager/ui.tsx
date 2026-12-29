"use client";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState, useTransition } from "react";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import type { dailyManagerReport, getDailyManagerSettings } from "@/server/services/daily-manager.service";
import { proposeGuideRulesAction, runDailyManagerAction, saveDailyManagerAction } from "./actions";

type Report = NonNullable<Awaited<ReturnType<typeof dailyManagerReport>>>;
type Settings = Awaited<ReturnType<typeof getDailyManagerSettings>>;
type Item = Report["items"][number];

const box = "rounded-xl border border-border bg-surface p-5";
const field = "mt-1 w-full rounded-lg border border-border bg-bg p-2 text-sm";

export function RunDailyManager({ running }: { running: boolean }) {
  const [pending, start] = useTransition();
  const [message, setMessage] = useState("");
  const router = useRouter();
  useEffect(() => {
    if (!running) return;
    const t = setInterval(() => router.refresh(), 3000);
    return () => clearInterval(t);
  }, [running, router]);
  return (
    <div className="space-y-2">
      <Button loading={pending || running} onClick={() => start(async () => {
        const r = await runDailyManagerAction();
        setMessage(r.ok ? "" : r.message ?? "Não foi possível rodar.");
        router.refresh();
      })}>{running ? "Analisando conversas" : "Rodar agora"}</Button>
      {message && <Alert tone="error">{message}</Alert>}
    </div>
  );
}

const STATUS: Record<string, string> = { RUNNING: "em andamento", DONE: "concluída", PARTIAL: "concluída com falhas", FAILED: "interrompida" };

export function DailyManagerReport({ report, startedAt }: { report: Report; startedAt: string }) {
  const { run, items } = report;
  const exceptions = items.filter((i) => i.exception);
  const office = items.filter((i) => i.pendingOf === "OFFICE" && !i.exception);
  const archive = items.filter((i) => i.archiveHint);
  const chase = items.filter((i) => i.pendingOf === "CLIENT" && i.taskId);
  const unsaved = items.filter((i) => i.unsavedFiles > 0 && !i.exception && i.pendingOf !== "OFFICE");
  const waitingClient = items.filter((i) => i.pendingOf === "CLIENT").length;
  return (
    <div className="space-y-5">
      <p className="text-sm text-muted">
        Última rodada em {startedAt}, {STATUS[run.status] ?? run.status}: {run.done} de {run.total} conversas{run.failed ? `, ${run.failed} com falha` : ""}. {office.length + exceptions.length} com o escritório, {waitingClient} aguardando o cliente.
      </p>
      {run.error && <Alert tone="error">{run.error}</Alert>}
      {exceptions.length > 0 && <Group title="Precisa da responsável do escritório" items={exceptions} />}
      {[...new Set(office.map((i) => i.assignee ?? "Sem responsável"))].map((who) => <Group key={who} title={`Clientes sem resposta · ${who}`} items={office.filter((i) => (i.assignee ?? "Sem responsável") === who)} />)}
      {chase.length > 0 && <Group title="Cobrar o cliente" items={chase} />}
      {unsaved.length > 0 && <Group title="Arquivos recebidos ainda não salvos" items={unsaved} />}
      {archive.length > 0 && <Group title="Sugestão de encerrar e arquivar" items={archive} />}
      {run.status === "DONE" && !exceptions.length && !office.length && <Alert tone="success">Nenhuma pendência do escritório.</Alert>}
      {report.answered.length > 0 && <Answered pairs={report.answered} />}
    </div>
  );
}

function Group({ title, items }: { title: string; items: Item[] }) {
  return (
    <section className={box}>
      <h2 className="font-semibold">{title} ({items.length})</h2>
      <ul className="mt-3 divide-y divide-border">{items.map((i) => <Row key={i.id} item={i} />)}</ul>
    </section>
  );
}

function Row({ item: i }: { item: Item }) {
  const [copied, setCopied] = useState(false);
  return (
    <li className="space-y-2 py-3">
      <p className="text-sm font-medium">
        {i.name}
        <span className="font-normal text-muted">{i.assignee ? ` · ${i.assignee}` : ""}{i.waitingDays !== null ? ` · mensagem de ${i.since}, ${i.waitingDays === 0 ? "hoje" : `há ${i.waitingDays} dia(s)`}` : ""}</span>
      </p>
      {i.exception && <p className="text-sm font-medium">{i.exception}</p>}
      <p className="text-sm text-muted">{i.summary}</p>
      {i.note && <p className="text-sm">{i.note}</p>}
      {i.unsavedFiles > 0 && <p className="text-sm">{i.unsavedFiles} arquivo(s) do cliente sem documento no sistema.</p>}
      {i.suggestion && <div className="whitespace-pre-wrap rounded-lg border border-border bg-bg p-3 text-sm">{i.suggestion}</div>}
      <div className="flex flex-wrap items-center gap-4 text-sm">
        <Link className="underline" href={`/atendimento?c=${i.conversationId}`}>Abrir conversa</Link>
        {i.taskId && <Link className="underline" href={`/tarefas/${i.taskId}`}>Abrir tarefa</Link>}
        {i.suggestion && <Button size="sm" variant="secondary" onClick={() => navigator.clipboard.writeText(i.suggestion).then(() => setCopied(true), () => setCopied(false))}>{copied ? "Copiado" : "Copiar sugestão"}</Button>}
      </div>
    </li>
  );
}

function Answered({ pairs }: { pairs: Report["answered"] }) {
  const [rules, setRules] = useState("");
  const [pending, start] = useTransition();
  return (
    <details className={box}>
      <summary className="cursor-pointer font-semibold">Como a equipe respondeu ({pairs.length})</summary>
      <ul className="mt-3 divide-y divide-border">{pairs.map((p) => (
        <li key={p.id} className="space-y-1 py-3 text-sm">
          <p className="font-medium">{p.name}</p>
          <p className="whitespace-pre-wrap text-muted">Sugerido: {p.suggestion}</p>
          <p className="whitespace-pre-wrap">Enviado: {p.sent}</p>
        </li>
      ))}</ul>
      <Button size="sm" variant="secondary" loading={pending} onClick={() => start(async () => {
        const r = await proposeGuideRulesAction();
        setRules(r.ok ? r.data ?? "" : r.message ?? "Não foi possível gerar.");
      })}>Propor regras novas</Button>
      {rules && <div className="mt-3 whitespace-pre-wrap rounded-lg border border-border bg-bg p-3 text-sm">{rules}</div>}
      <p className="mt-2 text-xs text-muted">Nada entra no guia sozinho: a regra aprovada deve ser escrita na Configuração.</p>
    </details>
  );
}

export function DailyManagerSettingsForm({ settings, members }: { settings: Settings; members: { id: string; name: string }[] }) {
  const [v, setV] = useState({ enabled: settings.enabled, runAt: settings.runAt, fallbackAssigneeId: settings.fallbackAssigneeId, manual: settings.manual, guide: settings.guide, chaseAfterDays: settings.chaseAfterDays });
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const [pending, start] = useTransition();
  const router = useRouter();
  const text = (key: "manual" | "guide", label: string, max: number) => (
    <div>
      <label className="block text-sm">{label}<textarea className={field} rows={10} maxLength={max} value={v[key]} onChange={(e) => setV({ ...v, [key]: e.target.value })} /></label>
      <label className="mt-1 block text-xs text-muted">Ou carregue o arquivo de texto: <input type="file" accept=".md,.txt" onChange={async (e) => {
        const file = e.target.files?.[0];
        if (file) { const content = await file.text(); setV((old) => ({ ...old, [key]: content.slice(0, max) })); }
      }} /></label>
    </div>
  );
  return (
    <details className={box} open={!settings.manual}>
      <summary className="cursor-pointer font-semibold">Configuração</summary>
      <div className="mt-4 space-y-4">
        {!settings.model && <Alert tone="warning">Falta a chave do provedor de IA no servidor. Sem ela o gestor não roda.</Alert>}
        {!settings.aiEnabled && <Alert tone="warning">A inteligência artificial está desligada neste escritório.</Alert>}
        {settings.model && <p className="text-sm text-muted">Modelo de IA em uso: {settings.model}. Nomes, mensagens e andamentos das conversas são enviados ao provedor; CPF, CNPJ e e-mail vão ocultos, e conversas de processo sigiloso ficam de fora.</p>}
        <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={v.enabled} onChange={(e) => setV({ ...v, enabled: e.target.checked })} /> Rodar sozinho todos os dias</label>
        <div className="grid gap-3 md:grid-cols-2">
          <label className="text-sm">Horário<input type="time" className={field} value={v.runAt} onChange={(e) => setV({ ...v, runAt: e.target.value })} /></label>
          <label className="text-sm">Quem recebe exceções e dúvidas<select className={field} value={v.fallbackAssigneeId} onChange={(e) => setV({ ...v, fallbackAssigneeId: e.target.value })}>{members.map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}</select></label>
        </div>
        <label className="block text-sm">Cobrar o cliente que não responde depois de quantos dias (0 não cobra)<input type="number" min={0} max={365} className={field} value={v.chaseAfterDays} onChange={(e) => setV({ ...v, chaseAfterDays: Number(e.target.value) })} /></label>
        {text("manual", "Manual de decisões", 40_000)}
        {text("guide", "Guia de respostas", 30_000)}
        {message && <Alert tone={message.ok ? "success" : "error"}>{message.text}</Alert>}
        <Button loading={pending} onClick={() => start(async () => {
          const r = await saveDailyManagerAction(v);
          setMessage({ ok: r.ok, text: r.ok ? "Configuração salva." : r.message ?? "Não foi possível salvar." });
          if (r.ok) router.refresh();
        })}>Salvar</Button>
      </div>
    </details>
  );
}
