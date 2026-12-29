"use client";

import { useRouter } from "next/navigation";
import * as React from "react";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Card, CardBody, CardHeader } from "@/components/ui/card";
import { Field, Input, Select } from "@/components/ui/form";
import { safeAction } from "@/lib/safe-action";
import { saveCommissionSettingsAction, setEntryCommissionAction } from "./commission-actions";

type Person = { userId: string; name: string; percent: string };
type Settings = { enabled: boolean; base: string; dueRule: string; dueDay: number; defaultPercent: string; useCaseResponsible: boolean; people: Person[] };

function useSave(okText: string) {
  const router = useRouter();
  const [pending, start] = React.useTransition();
  const [msg, setMsg] = React.useState<{ tone: "error" | "success"; text: string } | null>(null);
  const save = (fn: () => Promise<{ ok: boolean; message?: string }>) =>
    start(async () => {
      setMsg(null);
      const r = await safeAction(fn);
      setMsg(r.ok ? { tone: "success", text: okText } : { tone: "error", text: r.message ?? "Não foi possível salvar." });
      if (r.ok) router.refresh();
    });
  return { pending, msg, save };
}

export function CommissionSettingsCard({ initial, canManage }: { initial: Settings; canManage: boolean }) {
  const [s, setS] = React.useState(initial);
  const { pending, msg, save } = useSave("Regras de comissão salvas.");
  const set = <K extends keyof Settings>(k: K, v: Settings[K]) => setS((x) => ({ ...x, [k]: v }));
  return (
    <Card className="mt-4">
      <CardHeader title="Comissão sobre honorários" description="Gera sozinha o valor a pagar ao colaborador quando o honorário é recebido. Se você escolher a pessoa em um honorário que já recebeu algo, a comissão desse valor também é gerada." />
      <CardBody>
        <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); save(() => saveCommissionSettingsAction({ ...s, people: s.people.map(({ userId, percent }) => ({ userId, percent })) })); }}>
          {msg ? <Alert tone={msg.tone}>{msg.text}</Alert> : null}
          <fieldset disabled={!canManage || pending} className="space-y-4">
            <label className="flex items-center gap-2 text-sm font-medium"><input type="checkbox" checked={s.enabled} onChange={(e) => set("enabled", e.target.checked)} /> Gerar comissão automaticamente</label>
            <div className="grid gap-3 sm:grid-cols-2">
              <Field label="Calcular sobre" htmlFor="com-base">
                <Select id="com-base" value={s.base} onChange={(e) => set("base", e.target.value)}>
                  <option value="RECEIPT">Cada valor recebido (inclusive parcial)</option>
                  <option value="FULL">Só quando o honorário for quitado</option>
                </Select>
              </Field>
              <Field label="Percentual padrão do escritório (%)" htmlFor="com-default" hint="Usado quando a pessoa não tem um percentual próprio.">
                <Input id="com-default" inputMode="decimal" value={s.defaultPercent} onChange={(e) => set("defaultPercent", e.target.value)} placeholder="10" />
              </Field>
              <Field label="Pagar a comissão" htmlFor="com-due">
                <Select id="com-due" value={s.dueRule} onChange={(e) => set("dueRule", e.target.value)}>
                  <option value="NEXT_MONTH">No mês seguinte, em um dia fixo</option>
                  <option value="SAME_DAY">No mesmo dia do recebimento</option>
                </Select>
              </Field>
              {s.dueRule === "NEXT_MONTH" ? (
                <Field label="Dia do pagamento" htmlFor="com-day"><Input id="com-day" type="number" min={1} max={28} value={s.dueDay} onChange={(e) => set("dueDay", Number(e.target.value))} /></Field>
              ) : null}
            </div>
            <label className="flex items-start gap-2 text-sm"><input type="checkbox" className="mt-1" checked={s.useCaseResponsible} onChange={(e) => set("useCaseResponsible", e.target.checked)} /> <span>Se ninguém for escolhido no honorário, dar a comissão ao responsável pelo processo</span></label>
            <details>
              <summary className="cursor-pointer text-sm font-medium text-primary-text">Percentual de cada pessoa</summary>
              <ul className="mt-2 max-w-md space-y-2">
                {s.people.map((p, i) => (
                  <li key={p.userId} className="flex items-center justify-between gap-3 text-sm">
                    <span>{p.name}</span>
                    <Input aria-label={`Percentual de ${p.name}`} className="h-8 w-24 text-right" inputMode="decimal" value={p.percent} placeholder="padrão" onChange={(e) => set("people", s.people.map((x, j) => (j === i ? { ...x, percent: e.target.value } : x)))} />
                  </li>
                ))}
              </ul>
            </details>
          </fieldset>
          {canManage ? <Button type="submit" loading={pending}>Salvar regras</Button> : <p className="text-sm text-muted">Só quem administra o financeiro altera estas regras.</p>}
        </form>
      </CardBody>
    </Card>
  );
}

export function EntryCommissionForm({ entryId, people, initial, installments, canManage }: { entryId: string; people: Person[]; initial: { userId: string; percent: string }[]; installments: boolean; canManage: boolean }) {
  const [rows, setRows] = React.useState(initial);
  const [all, setAll] = React.useState(installments);
  const { pending, msg, save } = useSave("Comissão atualizada.");
  const change = (i: number, patch: Partial<{ userId: string; percent: string }>) => setRows((r) => r.map((x, j) => (j === i ? { ...x, ...patch } : x)));
  return (
    <div className="space-y-3">
      {msg ? <Alert tone={msg.tone}>{msg.text}</Alert> : null}
      {rows.map((row, i) => (
        <div key={i} className="flex flex-wrap items-center gap-2">
          <Select aria-label="Quem recebe" className="w-56" disabled={!canManage} value={row.userId} onChange={(e) => change(i, { userId: e.target.value })}>
            <option value="">Escolha a pessoa</option>
            {people.map((p) => <option key={p.userId} value={p.userId}>{p.name}</option>)}
          </Select>
          <Input aria-label="Percentual" className="w-28" inputMode="decimal" disabled={!canManage} placeholder={people.find((p) => p.userId === row.userId)?.percent ? `${people.find((p) => p.userId === row.userId)!.percent}%` : "padrão %"} value={row.percent} onChange={(e) => change(i, { percent: e.target.value })} />
          {canManage ? <Button type="button" variant="ghost" size="sm" onClick={() => setRows((r) => r.filter((_, j) => j !== i))}>Tirar</Button> : null}
        </div>
      ))}
      {canManage ? (
        <>
          {installments ? <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={all} onChange={(e) => setAll(e.target.checked)} /> Valer para todas as parcelas</label> : null}
          <div className="flex gap-2">
            <Button type="button" variant="secondary" size="sm" onClick={() => setRows((r) => [...r, { userId: "", percent: "" }])}>Adicionar pessoa</Button>
            <Button type="button" size="sm" loading={pending} onClick={() => save(() => setEntryCommissionAction(entryId, rows.filter((r) => r.userId), all))}>Salvar comissão</Button>
          </div>
        </>
      ) : null}
    </div>
  );
}
