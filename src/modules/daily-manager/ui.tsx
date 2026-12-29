"use client";
import { useRouter } from "next/navigation";
import Link from "next/link";
import { useEffect, useState, useTransition } from "react";
import { Alert } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { draftKey, loadDraft, saveDraft } from "@/modules/whatsapp/message-view";
import type { Group } from "@/server/services/daily-manager.rules";
import type { dailyManagerReport, getDailyManagerSettings } from "@/server/services/daily-manager.service";
import { proposeGuideRulesAction, resolveDailyItemAction, runDailyManagerAction, saveDailyManagerAction } from "./actions";

type Report = NonNullable<Awaited<ReturnType<typeof dailyManagerReport>>>;
type Settings = Awaited<ReturnType<typeof getDailyManagerSettings>>;
type Item = Report["items"][number];

const box = "rounded-xl border border-border bg-surface p-5";
const field = "mt-1 w-full rounded-lg border border-border bg-bg p-2 text-sm";

export function RunDailyManager({ running, progress }: { running: boolean; progress: string }) {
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
      })}>{running ? `Analisando ${progress}` : "Rodar agora"}</Button>
      {message && <Alert tone="error">{message}</Alert>}
    </div>
  );
}

const STATUS: Record<string, string> = { RUNNING: "em andamento", DONE: "concluída", PARTIAL: "concluída com falhas", FAILED: "interrompida" };
const FILTERS: { key: Group; label: string; title: string }[] = [
  { key: "urgent", label: "Urgente", title: "Urgente" },
  { key: "reply", label: "Responder", title: "Responder" },
  { key: "chase", label: "Cobrar", title: "Cobrar o cliente" },
  { key: "check", label: "Conferir", title: "Conferir" },
  { key: "waiting", label: "Aguardando", title: "Aguardando o cliente" },
];

export function DailyManagerReport({ report, startedAt, userId, canResolve }: { report: Report; startedAt: string; userId: string; canResolve: boolean }) {
  const { run } = report;
  const [filter, setFilter] = useState<Group | null>(null);
  const [who, setWho] = useState("");
  const [undo, setUndo] = useState<{ id: string; name: string } | null>(null);
  const [error, setError] = useState("");
  const [pending, start] = useTransition();
  const router = useRouter();
  const resolve = (id: string, name: string, resolved: boolean) => start(async () => {
    const r = await resolveDailyItemAction(id, resolved);
    setError(r.ok ? "" : r.message ?? "Não foi possível salvar.");
    if (r.ok) setUndo(resolved ? { id, name } : null);
    router.refresh();
  });
  const people = [...new Set(report.items.flatMap((i) => (i.assignee ? [i.assignee] : [])))].sort();
  const mine = report.items.filter((i) => !who || i.assignee === who);
  // "Aguardando o cliente" não é pendência do escritório: só aparece quando filtrado.
  const groups = FILTERS.filter((f) => (filter ? f.key === filter : f.key !== "waiting")).map((f) => ({ ...f, items: mine.filter((i) => i.group === f.key) })).filter((g) => g.items.length);
  return (
    <div className="space-y-4">
      <p className="text-sm text-muted">Última rodada em {startedAt}, {STATUS[run.status] ?? run.status}: {run.done} de {run.total} conversas{run.failed ? `, ${run.failed} com falha` : ""}.</p>
      {run.error && <Alert tone="error">{run.error}</Alert>}
      <div className="flex flex-wrap items-center gap-2" role="group" aria-label="Filtrar pendências">
        {FILTERS.map((f) => (
          <Button key={f.key} size="sm" variant={filter === f.key ? "primary" : "secondary"} aria-pressed={filter === f.key} onClick={() => setFilter(filter === f.key ? null : f.key)}>
            {f.label} {mine.filter((i) => i.group === f.key).length}
          </Button>
        ))}
        {people.length > 1 && (
          <select aria-label="Responsável" className="rounded-lg border border-border bg-surface p-2 text-sm" value={who} onChange={(e) => setWho(e.target.value)}>
            <option value="">Toda a equipe</option>
            {people.map((p) => <option key={p} value={p}>{p}</option>)}
          </select>
        )}
      </div>
      {undo && <Alert tone="success">{undo.name}: resolvido. <button type="button" className="underline" disabled={pending} onClick={() => resolve(undo.id, undo.name, false)}>Desfazer</button></Alert>}
      {error && <Alert tone="error">{error}</Alert>}
      {groups.map((g) => (
        <section key={g.key} aria-label={g.title}>
          <h2 className="mb-2 text-sm font-semibold">{g.title} ({g.items.length})</h2>
          <Card><ul className="divide-y divide-border">{g.items.map((i) => <Row key={i.id} item={i} userId={userId} busy={pending} onResolve={canResolve ? () => resolve(i.id, i.name, true) : null} />)}</ul></Card>
        </section>
      ))}
      {!groups.length && <Alert tone="success">{filter || who ? "Nada neste filtro." : "Nada pendente."}</Alert>}
    </div>
  );
}

const inDays = (n: number) => (n === 0 ? "hoje" : n === 1 ? "amanhã" : `em ${n} dias`);

function Row({ item: i, userId, busy, onResolve }: { item: Item; userId: string; busy: boolean; onResolve: (() => void) | null }) {
  const [copied, setCopied] = useState("");
  const router = useRouter();
  const open = () => {
    // Deixa a sugestão no campo de digitar (sem apagar o que já estava lá). Nada é enviado.
    const key = draftKey(userId, i.conversationId);
    if (i.suggestion && !loadDraft(key, false).text) saveDraft(key, { text: i.suggestion, note: false }, false);
    router.push(`/atendimento?c=${i.conversationId}`);
  };
  const reason = i.exception ?? (i.unsavedFiles > 0 && i.group === "check" ? `${i.unsavedFiles} arquivo(s) sem documento no sistema. Confira no Drive.` : i.group === "check" && i.archiveHint ? "Sugestão: encerrar e arquivar." : i.note ?? i.summary);
  return (
    <li className="space-y-2 p-4">
      <div className="flex flex-wrap items-center gap-2">
        {i.deadline && <Badge tone={i.group === "urgent" ? "danger" : "neutral"} title={`${i.deadline.label}: ${i.deadline.day}`}>{i.deadline.label} {inDays(i.deadline.days)}</Badge>}
        <span className="text-sm font-medium">{i.name}</span>
        <span className="text-xs text-muted">{[i.assignee, i.waitingDays === null ? null : i.waitingDays === 0 ? "mensagem de hoje" : `há ${i.waitingDays} dia(s)`].filter(Boolean).join(" · ")}</span>
        {i.newMessage && <Badge tone="warning">Mensagem nova</Badge>}
        {i.replied && <Badge tone="info">Já houve resposta</Badge>}
      </div>
      <p className="line-clamp-2 text-sm text-muted">{reason}</p>
      <div className="flex flex-wrap gap-2">
        <Button size="sm" onClick={open}>{i.group === "chase" ? "Cobrar" : i.suggestion ? "Responder" : "Abrir conversa"}</Button>
        {onResolve && <Button size="sm" variant="secondary" disabled={busy} onClick={onResolve}>Resolvido</Button>}
      </div>
      <details className="text-sm">
        <summary className="cursor-pointer py-1 text-muted">Ver detalhes</summary>
        <div className="mt-2 space-y-2">
          {i.deadline && <p>{i.deadline.label}: {i.deadline.day}.</p>}
          <p className="whitespace-pre-wrap text-muted">{i.summary}</p>
          {i.note && <p>{i.note}</p>}
          {i.unsavedFiles > 0 && <p>{i.unsavedFiles} arquivo(s) do cliente sem documento no sistema. Confira no Drive.</p>}
          {i.suggestion && (
            <>
              <p className="text-xs text-muted">Rascunho da IA. Confira antes de enviar.</p>
              <div className="whitespace-pre-wrap rounded-lg border border-border bg-bg p-3">{i.suggestion}</div>
              <Button size="sm" variant="secondary" onClick={() => navigator.clipboard.writeText(i.suggestion).then(() => setCopied("Copiado"), () => setCopied("Não copiou"))}>{copied || "Copiar"}</Button>
            </>
          )}
          {i.taskId && <p><Link className="underline" href={`/tarefas/${i.taskId}`}>Abrir tarefa</Link></p>}
        </div>
      </details>
    </li>
  );
}

export function Answered({ pairs }: { pairs: Report["answered"] }) {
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
    <div className={box}>
      <div className="space-y-4">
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
    </div>
  );
}
