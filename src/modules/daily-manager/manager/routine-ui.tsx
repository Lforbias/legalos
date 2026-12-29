"use client";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { Alert } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { addDays } from "@/lib/dates/ymd";
import type { routineOverview } from "@/server/services/manager-routine.service";
import { completeReturnAction, postponeItemsAction } from "./routine-actions";

type Overview = Awaited<ReturnType<typeof routineOverview>>;

const box = "rounded-xl border border-border bg-surface p-5";
const field = "mt-1 w-full rounded-lg border border-border bg-bg p-2 text-sm";

export function CopyReport({ text }: { text: string }) {
  const [label, setLabel] = useState("Copiar");
  return <Button variant="secondary" onClick={() => navigator.clipboard.writeText(text).then(() => setLabel("Copiado"), () => setLabel("Não copiou"))}>{label}</Button>;
}

export function Returns({ returns, canWrite }: { returns: Overview["returns"]; canWrite: boolean }) {
  const [error, setError] = useState("");
  const [pending, start] = useTransition();
  const router = useRouter();
  const groups = [["late", "Atrasados"], ["today", "Para hoje"], ["next", "Próximos"]] as const;
  return (
    <section className={`${box} space-y-3 print:hidden`} aria-label="Retornos combinados">
      <h2 className="font-semibold">Retornos combinados</h2>
      {error && <Alert tone="error">{error}</Alert>}
      {!returns.length && <p className="text-sm text-muted">Nenhum retorno em aberto.</p>}
      {groups.map(([key, title]) => {
        const rows = returns.filter((r) => r.when === key);
        return rows.length === 0 ? null : (
          <div key={key}>
            <h3 className="text-sm font-semibold">{title} ({rows.length})</h3>
            <ul className="divide-y divide-border">{rows.map((r) => (
              <li key={r.id} className="flex flex-wrap items-center gap-3 py-2 text-sm">
                <div className="min-w-0 flex-1 basis-56">
                  <p><Link className="font-medium underline" href={`/atendimento?c=${r.conversationId}`}>{r.name}</Link> <span className="text-xs text-muted">{r.due} · {r.assignee}</span></p>
                  <p className="text-muted">{r.note}</p>
                </div>
                {canWrite && <Button size="sm" variant="secondary" disabled={pending} onClick={() => start(async () => {
                  const res = await completeReturnAction(r.id);
                  setError(res.ok ? "" : res.message ?? "Não foi possível concluir.");
                  router.refresh();
                })}>Concluir</Button>}
              </li>
            ))}</ul>
          </div>
        );
      })}
    </section>
  );
}

export function Postpone({ pendingItems, members, today, userId }: { pendingItems: Overview["pending"]; members: Overview["members"]; today: string; userId: string }) {
  const [selected, setSelected] = useState<string[]>([]);
  const [day, setDay] = useState(addDays(today, 1));
  const [note, setNote] = useState("");
  const [assigneeId, setAssigneeId] = useState(userId);
  const [message, setMessage] = useState<{ tone: "success" | "warning" | "error"; lines: string[] } | null>(null);
  const [pending, start] = useTransition();
  const router = useRouter();
  const submit = () => {
    if (selected.length > 1 && !window.confirm(`Marcar retorno para ${selected.length} pendências?`)) return;
    start(async () => {
      const r = await postponeItemsAction({ itemIds: selected, day, note, assigneeId });
      if (r.ok && r.data) {
        setMessage({ tone: r.data.skipped.length ? "warning" : "success", lines: [`${r.data.done} retorno(s) marcado(s).`, ...r.data.skipped] });
        setSelected([]);
        setNote("");
      } else setMessage({ tone: "error", lines: [r.ok ? "" : r.message ?? "Não foi possível salvar."] });
      router.refresh();
    });
  };
  return (
    <section className={`${box} space-y-3 print:hidden`} aria-label="Adiar pendências">
      <h2 className="font-semibold">Combinar retorno (adiar)</h2>
      <p className="text-sm text-muted">Cria um lembrete interno às 9h do dia escolhido. Nada é enviado ao cliente, e a pendência sai da lista até esse dia (volta antes se o cliente escrever ou se o prazo vencer antes).</p>
      {message && <Alert tone={message.tone}>{message.lines.map((l, n) => <p key={n}>{l}</p>)}</Alert>}
      {!pendingItems.length ? <p className="text-sm text-muted">Nenhuma pendência para adiar.</p> : (
        <>
          <ul className="max-h-80 divide-y divide-border overflow-y-auto">{pendingItems.map((i) => (
            <li key={i.id}>
              <label className="flex flex-wrap items-center gap-2 py-2 text-sm">
                <input type="checkbox" checked={selected.includes(i.id)} onChange={(e) => setSelected(e.target.checked ? [...selected, i.id] : selected.filter((x) => x !== i.id))} />
                <span className="font-medium">{i.name}</span>
                <span className="text-xs text-muted">{i.assignee}</span>
                {i.group === "urgent" && <Badge tone="danger">Urgente</Badge>}
              </label>
            </li>
          ))}</ul>
          <div className="grid gap-3 md:grid-cols-2">
            <label className="text-sm">Retomar em<input type="date" min={addDays(today, 1)} max={addDays(today, 365)} className={field} value={day} onChange={(e) => setDay(e.target.value)} /></label>
            <label className="text-sm">Quem será lembrado<select className={field} value={assigneeId} onChange={(e) => setAssigneeId(e.target.value)}>{members.map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}</select></label>
          </div>
          <label className="block text-sm">O que fazer no retorno (opcional)<input className={field} maxLength={500} value={note} onChange={(e) => setNote(e.target.value)} /></label>
          <Button loading={pending} disabled={!selected.length} onClick={submit}>Marcar retorno{selected.length > 1 ? ` (${selected.length})` : ""}</Button>
        </>
      )}
    </section>
  );
}
