"use client";

import { useRouter } from "next/navigation";
import * as React from "react";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Input, Select } from "@/components/ui/form";
import { RINGS, type Ring } from "@/lib/admin/wave11";
import { safeAction } from "@/lib/safe-action";
import type { ActionState } from "@/lib/validation/common";
import { billingPauseAction, cancelPriceAction, savePreviewAction, schedulePriceAction, setRingAction, setRingVersionAction, setTrustAction, testPathAction } from "./wave11-actions";

function useRun() {
  const router = useRouter();
  const [pending, start] = React.useTransition();
  const [error, setError] = React.useState<string | null>(null);
  const run = (fn: () => Promise<ActionState>, after?: () => void) => {
    setError(null);
    start(async () => {
      const r = await safeAction(fn);
      if (!r.ok) setError(r.message ?? "Não foi possível concluir.");
      else {
        after?.();
        router.refresh();
      }
    });
  };
  return { run, pending, error: error ? <Alert tone="error">{error}</Alert> : null };
}

export function ProposalPreview({ id, previewUrl, beforeNote, afterNote }: { id: string; previewUrl: string | null; beforeNote: string | null; afterNote: string | null }) {
  const { run, pending, error } = useRun();
  const [v, setV] = React.useState({ previewUrl: previewUrl ?? "", beforeNote: beforeNote ?? "", afterNote: afterNote ?? "" });
  return (
    <div className="space-y-2 text-sm">
      {beforeNote || afterNote ? (
        <div className="grid gap-2 sm:grid-cols-2">
          <p className="rounded-md border border-border p-2"><span className="admin-eyebrow block">Antes</span><span className="whitespace-pre-wrap">{beforeNote ?? "—"}</span></p>
          <p className="rounded-md border border-border p-2"><span className="admin-eyebrow block">Depois</span><span className="whitespace-pre-wrap">{afterNote ?? "—"}</span></p>
        </div>
      ) : null}
      {previewUrl ? <a href={previewUrl} target="_blank" rel="noopener noreferrer" className="underline">Abrir o endereço de teste</a> : null}
      <details className="text-xs">
        <summary className="cursor-pointer select-none text-muted">Anotar antes e depois</summary>
        <div className="mt-1 space-y-1">
          {error}
          <Input aria-label="Como é hoje" value={v.beforeNote} onChange={(e) => setV({ ...v, beforeNote: e.target.value })} placeholder="Como é hoje" />
          <Input aria-label="Como fica" value={v.afterNote} onChange={(e) => setV({ ...v, afterNote: e.target.value })} placeholder="Como fica" />
          <Input aria-label="Endereço de teste" value={v.previewUrl} onChange={(e) => setV({ ...v, previewUrl: e.target.value })} placeholder="Endereço de teste (https://…)" />
          <Button size="sm" variant="secondary" loading={pending} onClick={() => run(() => savePreviewAction(id, v))}>Salvar</Button>
        </div>
      </details>
    </div>
  );
}

export function TestPathButton() {
  const { run, pending, error } = useRun();
  return <div className="space-y-2">{error}<Button size="sm" variant="secondary" loading={pending} onClick={() => run(testPathAction)}>Testar agora</Button></div>;
}

export function RingSelect({ id, ring }: { id: string; ring: Ring }) {
  const { run, pending, error } = useRun();
  return (
    <span className="flex items-center gap-2">
      {error}
      <Select aria-label="Onda de atualização" value={ring} disabled={pending} className="h-8 w-32 text-xs" onChange={(e) => run(() => setRingAction(id, e.target.value))}>
        {Object.entries(RINGS).map(([k, l]) => <option key={k} value={k}>{l}</option>)}
      </Select>
    </span>
  );
}

export function RingVersions({ perRing }: { perRing: Record<Ring, string | null> }) {
  return <div className="flex flex-wrap gap-3">{(Object.keys(RINGS) as Ring[]).map((r) => <RingVersion key={r} ring={r} value={perRing[r]} />)}</div>;
}
function RingVersion({ ring, value }: { ring: Ring; value: string | null }) {
  const { run, pending, error } = useRun();
  const [v, setV] = React.useState(value ?? "");
  return (
    <span className="flex items-center gap-2">
      {error}
      <Input aria-label={`Versão mínima da onda ${RINGS[ring]}`} value={v} onChange={(e) => setV(e.target.value)} placeholder={`${RINGS[ring]}: versão`} className="h-8 w-32" />
      <Button size="sm" variant="ghost" loading={pending} onClick={() => run(() => setRingVersionAction(ring, v))}>Salvar</Button>
    </span>
  );
}

export function TrustToggle({ on }: { on: boolean }) {
  const { run, pending, error } = useRun();
  return (
    <div className="space-y-1">
      {error}
      <label className="flex items-center gap-2 text-sm"><input type="checkbox" className="h-4 w-4" checked={on} disabled={pending} onChange={(e) => run(() => setTrustAction(e.target.checked))} /> Quem já teve 3 publicações aprovadas, sem remoção nem denúncia, publica direto</label>
    </div>
  );
}

export function SchedulePrice({ plans, scheduled }: { plans: { key: string; name: string }[]; scheduled: { planKey: string; priceCents: number; applyOn: Date }[] }) {
  const { run, pending, error } = useRun();
  const [plan, setPlan] = React.useState("");
  const [price, setPrice] = React.useState("");
  const [on, setOn] = React.useState("");
  return (
    <div className="space-y-2 text-sm">
      {error}
      <ul className="divide-y divide-border">
        {scheduled.map((s) => (
          <li key={s.planKey} className="flex flex-wrap items-center justify-between gap-2 py-1">
            <span>{s.planKey}: {(s.priceCents / 100).toLocaleString("pt-BR", { style: "currency", currency: "BRL" })} em {new Date(s.applyOn).toLocaleDateString("pt-BR", { timeZone: "UTC" })}</span>
            <Button size="sm" variant="ghost" loading={pending} onClick={() => run(() => cancelPriceAction(s.planKey))}>Cancelar</Button>
          </li>
        ))}
      </ul>
      {plans.length === 0 ? <p className="text-muted">Não há planos internos para reajustar. Os oficiais são definidos no código.</p> : (
        <div className="flex flex-wrap gap-2">
          <Select aria-label="Plano" value={plan} onChange={(e) => setPlan(e.target.value)} className="w-full sm:w-52">
            <option value="">Escolha o plano</option>
            {plans.map((p) => <option key={p.key} value={p.key}>{p.name}</option>)}
          </Select>
          <Input aria-label="Novo preço em reais" inputMode="decimal" value={price} onChange={(e) => setPrice(e.target.value)} placeholder="Novo preço (R$)" className="w-full sm:w-40" />
          <Input aria-label="Vale a partir de" type="date" value={on} onChange={(e) => setOn(e.target.value)} className="w-full sm:w-44" />
          <Button size="sm" loading={pending} disabled={!plan || !price || !on} onClick={() => run(() => schedulePriceAction(plan, Math.round(Number(price.replace(/\./g, "").replace(",", ".")) * 100), on), () => setPrice(""))}>Agendar</Button>
        </div>
      )}
    </div>
  );
}

export function BillingPause({ offices, paused }: { offices: { id: string; name: string }[]; paused: { organizationId: string; office: string; until: Date; reason: string }[] }) {
  const { run, pending, error } = useRun();
  const [org, setOrg] = React.useState("");
  const [until, setUntil] = React.useState("");
  const [reason, setReason] = React.useState("");
  return (
    <div className="space-y-2 text-sm">
      {error}
      <ul className="divide-y divide-border">
        {paused.map((p) => (
          <li key={p.organizationId} className="flex flex-wrap items-center justify-between gap-2 py-1">
            <span>{p.office}: pausada até {new Date(p.until).toLocaleDateString("pt-BR", { timeZone: "UTC" })} · {p.reason}</span>
            <Button size="sm" variant="ghost" loading={pending} onClick={() => run(() => billingPauseAction(p.organizationId, null, ""))}>Retomar</Button>
          </li>
        ))}
      </ul>
      <div className="flex flex-wrap gap-2">
        <Select aria-label="Escritório a pausar" value={org} onChange={(e) => setOrg(e.target.value)} className="w-full sm:w-56">
          <option value="">Escolha o escritório</option>
          {offices.map((o) => <option key={o.id} value={o.id}>{o.name}</option>)}
        </Select>
        <Input aria-label="Voltar a cobrar em" type="date" value={until} onChange={(e) => setUntil(e.target.value)} className="w-full sm:w-44" />
        <Input aria-label="Motivo da pausa" value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Motivo (recesso, aperto…)" className="w-full sm:w-56" />
        <Button size="sm" loading={pending} disabled={!org || !until || !reason} onClick={() => run(() => billingPauseAction(org, until, reason), () => { setOrg(""); setReason(""); })}>Pausar</Button>
      </div>
    </div>
  );
}
