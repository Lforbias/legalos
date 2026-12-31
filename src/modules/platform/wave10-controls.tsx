"use client";

import { useRouter } from "next/navigation";
import * as React from "react";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Input, Select } from "@/components/ui/form";
import { safeAction } from "@/lib/safe-action";
import type { ActionState } from "@/lib/validation/common";
import { addDemoSlotAction, bookDemoAction, confirmIdentityAction, removeDemoSlotAction, saveAuditStreamAction, saveChecklistAction, saveGiftPolicyAction, setSunsetAction } from "./wave10-actions";

function useRun() {
  const router = useRouter();
  const [pending, start] = React.useTransition();
  const [error, setError] = React.useState<string | null>(null);
  const run = <T,>(fn: () => Promise<ActionState<T>>, after?: (data: T | undefined) => void) => {
    setError(null);
    start(async () => {
      const r = await safeAction(fn);
      if (!r.ok) setError(r.message ?? "Não foi possível concluir.");
      else {
        after?.(r.data);
        router.refresh();
      }
    });
  };
  return { run, pending, error: error ? <Alert tone="error">{error}</Alert> : null };
}

const when = (d: Date) => new Date(d).toLocaleString("pt-BR", { timeZone: "America/Sao_Paulo", weekday: "short", day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" });

export function ConfirmIdentity({ until, minutes }: { until: Date | null; minutes: number }) {
  const { run, pending, error } = useRun();
  const [code, setCode] = React.useState("");
  return (
    <div className="mb-4 rounded-lg border border-border bg-surface p-3 text-sm">
      {error}
      {until ? <p role="status">Ações sensíveis liberadas até {new Date(until).toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit", timeZone: "America/Sao_Paulo" })}.</p> : (
        <form className="flex flex-wrap items-center gap-2" onSubmit={(e) => { e.preventDefault(); run(() => confirmIdentityAction(code), () => setCode("")); }}>
          <span className="min-w-0 flex-1">Liberar ações sensíveis por {minutes} minutos (desativar, excluir, mudar plano).</span>
          <Input aria-label="Código de dois fatores" autoComplete="one-time-code" inputMode="numeric" value={code} onChange={(e) => setCode(e.target.value)} placeholder="Código 2FA" className="w-36" />
          <Button type="submit" size="sm" loading={pending} disabled={code.length < 6}>Liberar</Button>
        </form>
      )}
    </div>
  );
}

export function ChecklistEditor({ items }: { items: { id: string; label: string; title: string; detail: string; href: string }[] }) {
  return <div className="space-y-2">{items.map((i) => <ChecklistRow key={i.id} item={i} />)}</div>;
}
function ChecklistRow({ item }: { item: { id: string; label: string; title: string; detail: string; href: string } }) {
  const { run, pending, error } = useRun();
  const [v, setV] = React.useState({ title: item.title, detail: item.detail, href: item.href });
  const [saved, setSaved] = React.useState(false);
  const set = (k: keyof typeof v, x: string) => { setSaved(false); setV((o) => ({ ...o, [k]: x })); };
  return (
    <details className="rounded-md border border-border p-2 text-sm">
      <summary className="cursor-pointer select-none">{item.label}{item.title || item.detail || item.href ? " (alterado)" : ""}</summary>
      <div className="mt-2 space-y-2">
        {error}
        <Input aria-label={`Título de ${item.label}`} value={v.title} onChange={(e) => set("title", e.target.value)} placeholder="Título (vazio = padrão)" />
        <Input aria-label={`Texto de ${item.label}`} value={v.detail} onChange={(e) => set("detail", e.target.value)} placeholder="Texto (vazio = padrão)" />
        <Input aria-label={`Link de ${item.label}`} value={v.href} onChange={(e) => set("href", e.target.value)} placeholder="Link interno (vazio = padrão)" />
        <Button size="sm" loading={pending} onClick={() => run(() => saveChecklistAction(item.id, v), () => setSaved(true))}>Salvar</Button>
        {saved ? <span className="ml-2 text-success">Salvo.</span> : null}
      </div>
    </details>
  );
}

export function GiftPolicyForm({ maxUses, requireEnd }: { maxUses: number | null; requireEnd: boolean }) {
  const { run, pending, error } = useRun();
  const [max, setMax] = React.useState(maxUses === null ? "" : String(maxUses));
  const [end, setEnd] = React.useState(requireEnd);
  return (
    <div className="space-y-2 text-sm">
      {error}
      <div className="flex flex-wrap items-center gap-3">
        <Input aria-label="Teto de usos por código" inputMode="numeric" value={max} onChange={(e) => setMax(e.target.value.replace(/\D/g, ""))} placeholder="Teto de usos (vazio = sem)" className="w-full sm:w-56" />
        <label className="flex items-center gap-2"><input type="checkbox" className="h-4 w-4" checked={end} onChange={(e) => setEnd(e.target.checked)} /> Data final obrigatória</label>
        <Button size="sm" loading={pending} onClick={() => run(() => saveGiftPolicyAction(max ? Number(max) : null, end))}>Salvar regra</Button>
      </div>
    </div>
  );
}

export function SunsetForm({ items }: { items: { prefix: string; date: string; callers: { office: string; calls: number }[] }[] }) {
  const { run, pending, error } = useRun();
  const [prefix, setPrefix] = React.useState("");
  const [date, setDate] = React.useState("");
  return (
    <div className="space-y-2 text-sm">
      {error}
      <ul className="divide-y divide-border">
        {items.map((s) => (
          <li key={s.prefix} className="flex flex-wrap items-center justify-between gap-2 py-1">
            <span><code>{s.prefix}</code> sai em {s.date.split("-").reverse().join("/")} · {s.callers.length ? s.callers.map((c) => `${c.office} (${c.calls})`).join(", ") : "ninguém chamou nos últimos 14 dias"}</span>
            <Button size="sm" variant="ghost" loading={pending} onClick={() => run(() => setSunsetAction(s.prefix, null))}>Cancelar aviso</Button>
          </li>
        ))}
      </ul>
      <div className="flex flex-wrap gap-2">
        <Input aria-label="Caminho da API que vai sair" value={prefix} onChange={(e) => setPrefix(e.target.value)} placeholder="/api/v1/..." className="w-full sm:w-64" />
        <Input aria-label="Data em que sai do ar" type="date" value={date} onChange={(e) => setDate(e.target.value)} className="w-full sm:w-44" />
        <Button size="sm" loading={pending} disabled={!prefix || !date} onClick={() => run(() => setSunsetAction(prefix, date), () => setPrefix(""))}>Avisar</Button>
      </div>
    </div>
  );
}

export function AuditStreamForm({ url }: { url: string }) {
  const { run, pending, error } = useRun();
  const [value, setValue] = React.useState(url);
  const [secret, setSecret] = React.useState<string | null>(null);
  return (
    <div className="space-y-2">
      {error}
      {secret ? <Alert tone="success">Segredo de assinatura, mostrado só agora: <code className="break-all">{secret}</code></Alert> : null}
      <div className="flex flex-wrap gap-2">
        <Input aria-label="Endereço de destino da cópia" value={value} onChange={(e) => setValue(e.target.value)} placeholder="https://... (vazio desliga)" className="w-full sm:w-96" />
        <Button size="sm" loading={pending} onClick={() => run(() => saveAuditStreamAction(value), (d) => setSecret(d?.secret ?? null))}>Salvar destino</Button>
      </div>
    </div>
  );
}

export function DemoSlots({ slots }: { slots: { id: string; startsAt: Date; booked: boolean }[] }) {
  const { run, pending, error } = useRun();
  const [at, setAt] = React.useState("");
  return (
    <div className="space-y-2 text-sm">
      {error}
      <ul className="divide-y divide-border">
        {slots.map((s) => (
          <li key={s.id} className="flex flex-wrap items-center justify-between gap-2 py-1">
            <span>{when(s.startsAt)} · {s.booked ? "agendado" : "livre"}</span>
            {s.booked ? null : <Button size="sm" variant="ghost" loading={pending} onClick={() => run(() => removeDemoSlotAction(s.id))}>Tirar</Button>}
          </li>
        ))}
      </ul>
      <div className="flex flex-wrap gap-2">
        <Input aria-label="Novo horário (de São Paulo)" type="datetime-local" value={at} onChange={(e) => setAt(e.target.value)} className="w-full sm:w-60" />
        <Button size="sm" loading={pending} disabled={!at} onClick={() => run(() => addDemoSlotAction(at), () => setAt(""))}>Abrir horário</Button>
      </div>
    </div>
  );
}

export function BookDemoForm({ slots }: { slots: { id: string; startsAt: Date }[] }) {
  const { run, pending, error } = useRun();
  const [v, setV] = React.useState({ slot: "", name: "", office: "", phone: "", website: "" });
  const [done, setDone] = React.useState(false);
  const set = (k: keyof typeof v, x: string) => setV((o) => ({ ...o, [k]: x }));
  if (done) return <Alert tone="success">Demonstração marcada. Vamos confirmar pelo telefone.</Alert>;
  if (!slots.length) return <p className="text-sm text-muted">Sem horários abertos agora. Volte em alguns dias.</p>;
  return (
    <form className="space-y-3 text-sm" onSubmit={(e) => { e.preventDefault(); run(() => bookDemoAction(v.slot, v), () => setDone(true)); }}>
      {error}
      <Select aria-label="Horário (de São Paulo)" required value={v.slot} onChange={(e) => set("slot", e.target.value)}>
        <option value="">Escolha um horário</option>
        {slots.map((s) => <option key={s.id} value={s.id}>{when(s.startsAt)}</option>)}
      </Select>
      <Input aria-label="Seu nome" required placeholder="Seu nome" value={v.name} onChange={(e) => set("name", e.target.value)} />
      <Input aria-label="Escritório" required placeholder="Nome do escritório" value={v.office} onChange={(e) => set("office", e.target.value)} />
      <Input aria-label="Telefone com DDD" required inputMode="tel" placeholder="Telefone com DDD" value={v.phone} onChange={(e) => set("phone", e.target.value)} />
      <input type="text" name="website" tabIndex={-1} autoComplete="off" aria-hidden="true" className="hidden" value={v.website} onChange={(e) => set("website", e.target.value)} />
      <Button type="submit" loading={pending}>Marcar demonstração</Button>
    </form>
  );
}
