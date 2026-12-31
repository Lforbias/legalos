"use client";

import { useRouter } from "next/navigation";
import * as React from "react";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { ConfirmAction } from "@/components/ui/confirm-action";
import { Input, Select } from "@/components/ui/form";
import type { ActionState } from "@/lib/validation/common";
import { archiveOrganizationAction, grantCreditsAction, reactivateOrganizationAction, setCreditsEnabledAction, setSubscriptionAction, updatePlanAction, setUserDisabledAction, suspendOrganizationAction, unlockUserAction } from "./actions";
import { safeAction } from "@/lib/safe-action";

function useRun() {
  const router = useRouter();
  const [pending, start] = React.useTransition();
  const [error, setError] = React.useState<string | null>(null);
  const run = (fn: () => Promise<ActionState>, after?: () => void) => {
    setError(null);
    start(async () => {
      const r = await safeAction(fn);
      if (!r.ok) setError(Object.values(r.fieldErrors ?? {})[0]?.[0] ?? r.message ?? "Não foi possível concluir.");
      else after?.();
      if (!r.offline) router.refresh();
    });
  };
  return { run, pending, error };
}

export function OrgSuspendControl({ orgId, suspended }: { orgId: string; suspended: boolean }) {
  const { run, pending, error } = useRun();
  const [asking, setAsking] = React.useState(false);
  const [reason, setReason] = React.useState("");
  if (suspended)
    return (
      <div className="space-y-1">
        {error ? <Alert tone="error">{error}</Alert> : null}
        <Button size="sm" variant="secondary" loading={pending} onClick={() => run(() => reactivateOrganizationAction(orgId))}>Reativar</Button>
      </div>
    );
  return (
    <div className="space-y-2">
      {error ? <Alert tone="error">{error}</Alert> : null}
      {asking ? (
        <div className="space-y-2">
          <label htmlFor={`reason-${orgId}`} className="block text-xs text-muted">Motivo (fica registrado)</label>
          <Input id={`reason-${orgId}`} value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Ex.: inadimplência" />
          <div className="flex gap-2">
            <Button size="sm" variant="danger" loading={pending} onClick={() => run(() => suspendOrganizationAction(orgId, reason), () => { setAsking(false); setReason(""); })}>Confirmar suspensão</Button>
            <Button size="sm" variant="ghost" onClick={() => setAsking(false)}>Cancelar</Button>
          </div>
        </div>
      ) : (
        <Button size="sm" variant="secondary" onClick={() => setAsking(true)}>Suspender…</Button>
      )}
    </div>
  );
}

export function OrgArchiveControl({ orgId, name, suspended }: { orgId: string; name: string; suspended: boolean }) {
  const { run, pending, error } = useRun();
  const [asking, setAsking] = React.useState(false);
  const [typedName, setTypedName] = React.useState("");
  const [why, setWhy] = React.useState("");
  return (
    <div className="mt-2 space-y-2">
      {error ? <Alert tone="error">{error}</Alert> : null}
      {asking ? (
        <div className="max-w-72 space-y-2 rounded-md border border-danger/40 p-2">
          <p className="text-xs text-muted">{suspended ? "O escritório sairá do sistema e seus membros perderão o acesso." : "O escritório será suspenso e sairá do sistema; seus membros perderão o acesso."} O histórico e os dados serão mantidos no banco, registrados como excluídos. Digite o nome exato para confirmar.</p>
          <label htmlFor={`archive-office-${orgId}`} className="block text-xs text-muted">Nome do escritório</label>
          <Input id={`archive-office-${orgId}`} value={typedName} onChange={(e) => setTypedName(e.target.value)} autoComplete="off" />
          <label htmlFor={`archive-why-${orgId}`} className="block text-xs text-muted">Motivo (fica registrado)</label>
          <Input id={`archive-why-${orgId}`} value={why} onChange={(e) => setWhy(e.target.value)} maxLength={300} />
          <div className="flex gap-2">
            <Button size="sm" variant="danger" loading={pending} disabled={typedName.trim() !== name || why.trim().length < 3} onClick={() => run(() => archiveOrganizationAction(orgId, typedName, why), () => { setAsking(false); setTypedName(""); })}>Excluir escritório</Button>
            <Button size="sm" variant="ghost" disabled={pending} onClick={() => { setAsking(false); setTypedName(""); }}>Cancelar</Button>
          </div>
        </div>
      ) : (
        <Button size="sm" variant="danger" onClick={() => setAsking(true)}>Excluir escritório…</Button>
      )}
    </div>
  );
}

export function UserControls({ userId, disabled, locked, protectedUser }: { userId: string; disabled: boolean; locked: boolean; protectedUser: boolean }) {
  const { run, pending, error } = useRun();
  const router = useRouter();
  if (protectedUser) return <span className="text-xs text-muted">Protegido</span>;
  return (
    <div className="space-y-1">
      {error ? <Alert tone="error">{error}</Alert> : null}
      <div className="flex flex-wrap gap-2">
        {disabled ? (
          <Button size="sm" variant="secondary" loading={pending} onClick={() => run(() => setUserDisabledAction(userId, false))}>Reativar</Button>
        ) : (
          <ConfirmAction label="Desativar" confirmLabel="Desativar usuário" description="Todas as sessões deste usuário, em todos os escritórios, serão encerradas." trigger={{ variant: "secondary" }} action={() => setUserDisabledAction(userId, true)} onDone={() => router.refresh()} />
        )}
        {locked ? <Button size="sm" variant="ghost" loading={pending} onClick={() => run(() => unlockUserAction(userId))}>Desbloquear</Button> : null}
      </div>
    </div>
  );
}

const STATUS_OPTIONS = [["TRIALING", "Em teste"], ["ACTIVE", "Ativa (paga)"], ["PAST_DUE", "Pagamento em atraso"], ["CANCELED", "Cancelada"]] as const;

export function SubscriptionControl({ orgId, plans, current }: { orgId: string; plans: { key: string; name: string }[]; current: { planKey: string; status: string } | null }) {
  const { run, pending, error } = useRun();
  const [open, setOpen] = React.useState(false);
  const [planKey, setPlanKey] = React.useState(current?.planKey ?? plans[0]?.key ?? "");
  const [status, setStatus] = React.useState(current?.status ?? "TRIALING");
  const [days, setDays] = React.useState("");
  const [note, setNote] = React.useState("");
  if (!open) return <Button size="sm" variant="ghost" onClick={() => setOpen(true)} data-testid={`sub-open-${orgId}`}>Plano…</Button>;
  const n = days.trim() === "" ? null : Number(days);
  return (
    <div className="mt-2 space-y-2 rounded-md border border-border p-2" data-testid={`sub-form-${orgId}`}>
      {error ? <Alert tone="error">{error}</Alert> : null}
      <label className="block text-xs text-muted" htmlFor={`plan-${orgId}`}>Plano</label>
      <Select id={`plan-${orgId}`} value={planKey} onChange={(e) => setPlanKey(e.target.value)}>
        {plans.map((p) => <option key={p.key} value={p.key}>{p.name}</option>)}
      </Select>
      <label className="block text-xs text-muted" htmlFor={`st-${orgId}`}>Situação</label>
      <Select id={`st-${orgId}`} value={status} onChange={(e) => setStatus(e.target.value)}>
        {STATUS_OPTIONS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
      </Select>
      {status === "TRIALING" || status === "ACTIVE" ? (
        <>
          <label className="block text-xs text-muted" htmlFor={`d-${orgId}`}>{status === "TRIALING" ? "Teste termina daqui a (dias)" : "Período pago termina daqui a (dias)"}</label>
          <Input id={`d-${orgId}`} inputMode="numeric" value={days} onChange={(e) => setDays(e.target.value.replace(/\D/g, ""))} placeholder="vazio = manter" />
        </>
      ) : null}
      <label className="block text-xs text-muted" htmlFor={`n-${orgId}`}>Observação (fica registrada)</label>
      <Input id={`n-${orgId}`} value={note} onChange={(e) => setNote(e.target.value)} placeholder="Ex.: pago via PIX em 20/10" />
      <div className="flex gap-2">
        <Button size="sm" loading={pending} onClick={() => run(() => setSubscriptionAction(orgId, { planKey, status, ...(status === "TRIALING" ? { trialDays: n } : status === "ACTIVE" ? { periodDays: n } : {}), note: note || null }), () => setOpen(false))}>Salvar</Button>
        <Button size="sm" variant="ghost" onClick={() => setOpen(false)}>Cancelar</Button>
      </div>
    </div>
  );
}

type PlanRow = { key: string; name: string; priceCents: number | null; maxUsers: number | null; maxProcesses: number | null; maxWhatsappNumbers: number | null; maxStorageMb: number | null; maxAiTokensMonth: number | null; official: boolean };

/** Edita preço (em reais) e limites de um plano. Campo vazio = sem preço / sem limite. */
export function PlanEditor({ plan }: { plan: PlanRow }) {
  const { run, pending, error } = useRun();
  const [saved, setSaved] = React.useState(false);
  const [price, setPrice] = React.useState(plan.priceCents == null ? "" : (plan.priceCents / 100).toFixed(2).replace(".", ","));
  const [users, setUsers] = React.useState(plan.maxUsers == null ? "" : String(plan.maxUsers));
  const [processes, setProcesses] = React.useState(plan.maxProcesses == null ? "" : String(plan.maxProcesses));
  const [numbers, setNumbers] = React.useState(plan.maxWhatsappNumbers == null ? "" : String(plan.maxWhatsappNumbers));
  const [storage, setStorage] = React.useState(plan.maxStorageMb == null ? "" : String(plan.maxStorageMb));
  const [ai, setAi] = React.useState(plan.maxAiTokensMonth == null ? "" : String(plan.maxAiTokensMonth));
  const toInt = (v: string) => (v.trim() === "" ? null : Number(v.trim()));
  const toCents = (v: string) => {
    const t = v.trim().replace(/\./g, "").replace(",", ".");
    return t === "" ? null : Math.round(Number(t) * 100);
  };
  if (plan.official) {
    return <div className="space-y-2 text-sm"><p>Plano comercial oficial. Preço e limites vêm do catálogo público central e não podem ser alterados por aqui.</p><p className="text-xs text-muted">Preço: {plan.priceCents == null ? "não definido" : (plan.priceCents / 100).toLocaleString("pt-BR", { style: "currency", currency: "BRL" })}/mês · {plan.maxUsers ?? "Ilimitado"} usuários · {plan.maxProcesses?.toLocaleString("pt-BR") ?? "Ilimitado"} processos · {plan.maxWhatsappNumbers ?? "limite técnico atual"} números de WhatsApp.</p></div>;
  }
  return (
    <div className="space-y-2" data-testid={`plan-edit-${plan.key}`}>
      {error ? <Alert tone="error">{error}</Alert> : null}
      {saved && !error ? <Alert tone="success">Plano salvo.</Alert> : null}
      <div className="grid gap-2 sm:grid-cols-3">
        <div><label htmlFor={`price-${plan.key}`} className="mb-1 block text-xs text-muted">Preço mensal (R$)</label><Input id={`price-${plan.key}`} inputMode="decimal" value={price} onChange={(e) => setPrice(e.target.value)} placeholder="sem preço" /></div>
        <div><label htmlFor={`users-${plan.key}`} className="mb-1 block text-xs text-muted">Usuários</label><Input id={`users-${plan.key}`} inputMode="numeric" value={users} onChange={(e) => setUsers(e.target.value)} placeholder="ilimitado" /></div>
        <div><label htmlFor={`processes-${plan.key}`} className="mb-1 block text-xs text-muted">Processos</label><Input id={`processes-${plan.key}`} inputMode="numeric" value={processes} onChange={(e) => setProcesses(e.target.value)} placeholder="ilimitado" /></div>
        <div><label htmlFor={`numbers-${plan.key}`} className="mb-1 block text-xs text-muted">Números de WhatsApp</label><Input id={`numbers-${plan.key}`} inputMode="numeric" value={numbers} onChange={(e) => setNumbers(e.target.value)} placeholder="limite técnico atual" /></div>
        <div><label htmlFor={`storage-${plan.key}`} className="mb-1 block text-xs text-muted">Armazenamento (MB)</label><Input id={`storage-${plan.key}`} inputMode="numeric" value={storage} onChange={(e) => setStorage(e.target.value)} placeholder="ilimitado" /></div>
        <div><label htmlFor={`ai-${plan.key}`} className="mb-1 block text-xs text-muted">IA (tokens/mês; 0 = sem IA)</label><Input id={`ai-${plan.key}`} inputMode="numeric" value={ai} onChange={(e) => setAi(e.target.value)} placeholder="ilimitado" /></div>
      </div>
      <Button size="sm" loading={pending} onClick={() => { setSaved(false); run(() => updatePlanAction(plan.key, { priceCents: toCents(price), maxUsers: toInt(users), maxProcesses: toInt(processes), maxWhatsappNumbers: toInt(numbers), maxStorageMb: toInt(storage), maxAiTokensMonth: toInt(ai) }), () => setSaved(true)); }} data-testid={`plan-save-${plan.key}`}>Salvar plano</Button>
    </div>
  );
}

/** Créditos do escritório: liga/desliga a cobrança por créditos e concede lotes (com validade opcional). */
export function CreditsControl({ orgId, enabled, balance }: { orgId: string; enabled: boolean; balance: number }) {
  const { run, pending, error } = useRun();
  const [open, setOpen] = React.useState(false);
  const [amount, setAmount] = React.useState("");
  const [days, setDays] = React.useState("");
  const [note, setNote] = React.useState("");
  return (
    <div className="mt-2 text-xs">
      <p className="text-muted">Créditos: {enabled ? `ligado · saldo ${balance.toLocaleString("pt-BR")}` : "desligado"}</p>
      {error ? <Alert tone="error">{error}</Alert> : null}
      {!open ? (
        <Button size="sm" variant="ghost" onClick={() => setOpen(true)} data-testid={`credits-open-${orgId}`}>Créditos…</Button>
      ) : (
        <div className="mt-1 space-y-2 rounded-md border border-border p-2" data-testid={`credits-form-${orgId}`}>
          <Button size="sm" variant="secondary" loading={pending} onClick={() => run(() => setCreditsEnabledAction(orgId, !enabled))}>{enabled ? "Desligar cobrança por créditos" : "Ligar cobrança por créditos"}</Button>
          <label className="block text-muted" htmlFor={`ca-${orgId}`}>Conceder créditos</label>
          <Input id={`ca-${orgId}`} inputMode="numeric" value={amount} onChange={(e) => setAmount(e.target.value.replace(/\D/g, ""))} placeholder="quantidade" />
          <label className="block text-muted" htmlFor={`cd-${orgId}`}>Validade (dias; vazio = sem validade)</label>
          <Input id={`cd-${orgId}`} inputMode="numeric" value={days} onChange={(e) => setDays(e.target.value.replace(/\D/g, ""))} />
          <Input aria-label="Observação" value={note} onChange={(e) => setNote(e.target.value)} placeholder="Observação (fica registrada)" />
          <div className="flex gap-2">
            <Button size="sm" loading={pending} disabled={!amount} onClick={() => run(() => grantCreditsAction(orgId, { amount: Number(amount), expiresInDays: days ? Number(days) : null, note: note || null }), () => { setAmount(""); setDays(""); setNote(""); setOpen(false); })}>Conceder</Button>
            <Button size="sm" variant="ghost" onClick={() => setOpen(false)}>Fechar</Button>
          </div>
        </div>
      )}
    </div>
  );
}
