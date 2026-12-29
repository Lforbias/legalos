"use client";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { Alert } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import type { TeamPerson } from "@/server/services/manager-team.service";
import { reassignEntriesAction, remindOwnerAction } from "./team-actions";

const field = "rounded-lg border border-border bg-surface p-2 text-sm";
const ago = (n: number) => (n === 0 ? "de hoje" : `há ${n} dia(s)`);

export function TeamBoard({ people, members, userId }: { people: TeamPerson[]; members: { id: string; name: string }[]; userId: string }) {
  const [marked, setMarked] = useState<string[]>([]);
  const [to, setTo] = useState("");
  const [note, setNote] = useState("");
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const [pending, start] = useTransition();
  const router = useRouter();
  const all = people.flatMap((p) => p.entries);
  // Depois de mover ou resolver, a marcação de um item que sumiu não conta.
  const selected = marked.filter((k) => all.some((e) => e.key === k));
  const pausedIds = new Set(people.filter((p) => p.paused).map((p) => p.id));

  const remind = (personId: string, keys?: string[]) => start(async () => {
    const r = await remindOwnerAction(personId, keys, note);
    setMessage(r.ok
      ? { ok: true, text: `Aviso interno enviado sobre ${r.data!.reminded} pendência(s)${r.data!.skipped ? `; ${r.data!.skipped} já lembrada(s) hoje ou sem acesso` : ""}. Nada foi enviado a cliente.` }
      : { ok: false, text: r.message ?? "Não foi possível avisar." });
    router.refresh();
  });
  const move = () => {
    const name = members.find((m) => m.id === to)?.name;
    if (!name || !window.confirm(`Passar ${selected.length} pendência(s) para ${name}?`)) return;
    start(async () => {
      const r = await reassignEntriesAction(selected, to);
      if (!r.ok) return setMessage({ ok: false, text: r.message ?? "Não foi possível mover." });
      const { moved, skipped } = r.data!;
      setMessage({ ok: !skipped.length, text: `${moved} movida(s) para ${name}.${skipped.length ? ` Ficaram de fora: ${skipped.map((s) => `${s.name} (${s.reason})`).join("; ")}.` : ""}` });
      setMarked([]);
      router.refresh();
    });
  };

  return (
    <div className="space-y-4">
      <label className="block text-sm">Recado do lembrete (opcional, só a equipe vê)
        <input className={`${field} mt-1 w-full`} maxLength={200} value={note} onChange={(e) => setNote(e.target.value)} placeholder="Ex.: responder até as 14h" />
      </label>
      {selected.length > 0 && (
        <div className="sticky top-2 z-10 flex flex-wrap items-center gap-2 rounded-xl border border-border bg-surface p-3">
          <span className="text-sm font-medium">{selected.length} marcada(s)</span>
          <select aria-label="Passar para" className={field} value={to} onChange={(e) => setTo(e.target.value)}>
            <option value="">Passar para…</option>
            {members.map((m) => <option key={m.id} value={m.id}>{m.name}{pausedIds.has(m.id) ? " (em pausa)" : ""}</option>)}
          </select>
          <Button size="sm" disabled={!to} loading={pending} onClick={move}>Mover</Button>
          <Button size="sm" variant="secondary" onClick={() => setMarked([])}>Limpar</Button>
        </div>
      )}
      {message && <Alert tone={message.ok ? "success" : "warning"}>{message.text}</Alert>}
      {people.map((p) => (
        <Card key={p.id ?? "none"}>
          <section aria-label={p.name} className="p-4">
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="text-sm font-semibold">{p.name}</h2>
              {p.paused && <Badge tone="warning">Em pausa</Badge>}
              {p.urgent > 0 && <Badge tone="danger">{p.urgent} urgente(s)</Badge>}
              {p.id && p.id !== userId && p.entries.length > 0 && (
                <Button size="sm" variant="secondary" className="ml-auto" disabled={pending} onClick={() => remind(p.id!)}>Lembrar responsável</Button>
              )}
            </div>
            <p className="mt-1 text-sm">
              {p.waiting} cliente(s) esperando resposta{p.oldestWaitingDays === null ? "" : ` (o mais antigo ${ago(p.oldestWaitingDays)})`} · {p.overdueTasks} tarefa(s) vencida(s) · {p.overdueFollowUps} retorno(s) vencido(s)
            </p>
            <p className="text-xs text-muted">Carga: {p.openConversations} conversa(s) aberta(s), {p.openTasks} tarefa(s) aberta(s).</p>
            {p.entries.length > 0 && (
              <details className="mt-2 text-sm">
                <summary className="cursor-pointer py-1 text-muted">Ver pendências ({p.entries.length})</summary>
                <label className="mt-1 flex items-center gap-2 text-xs text-muted">
                  <input type="checkbox" checked={p.entries.every((e) => selected.includes(e.key))} onChange={(ev) => {
                    const keys = p.entries.map((e) => e.key);
                    setMarked(ev.target.checked ? [...new Set([...selected, ...keys])] : selected.filter((k) => !keys.includes(k)));
                  }} /> Marcar todas
                </label>
                <ul className="divide-y divide-border">
                  {p.entries.map((e) => (
                    <li key={e.key} className="flex items-start gap-3 py-3">
                      <input type="checkbox" className="mt-1" aria-label={`Marcar ${e.name}`} checked={selected.includes(e.key)} onChange={(ev) => setMarked(ev.target.checked ? [...selected, e.key] : selected.filter((k) => k !== e.key))} />
                      <div className="min-w-0 flex-1 space-y-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <Link className="font-medium underline" href={e.href}>{e.name}</Link>
                          {e.waitingDays !== null && <span className="text-xs text-muted">espera {ago(e.waitingDays)}</span>}
                          {e.reminded && <Badge tone="info">{e.reminded}</Badge>}
                        </div>
                        {e.urgent && <p className="text-muted">Urgente: {e.urgent}</p>}
                        {e.overdueTask && <p className="text-muted">Tarefa vencida: {e.overdueTask}</p>}
                        {e.overdueFollowUp && <p className="text-muted">Retorno vencido: {e.overdueFollowUp}</p>}
                      </div>
                      {p.id && p.id !== userId && <Button size="sm" variant="secondary" disabled={pending} onClick={() => remind(p.id!, [e.key])}>Lembrar</Button>}
                    </li>
                  ))}
                </ul>
              </details>
            )}
          </section>
        </Card>
      ))}
    </div>
  );
}
