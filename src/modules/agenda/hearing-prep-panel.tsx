"use client";

import { useRouter } from "next/navigation";
import * as React from "react";
import { Alert } from "@/components/ui/alert";
import { Button, buttonVariants } from "@/components/ui/button";
import { Card, CardBody, CardHeader } from "@/components/ui/card";
import { Field, Input, Textarea } from "@/components/ui/form";
import { formatPhone } from "@/lib/format/phone";
import { waLink } from "@/lib/whatsapp/wa-link";
import { MAX_WITNESSES, type HearingPrepInput, type Witness } from "./hearing-prep";
import { saveHearingPrepAction } from "./hearing-prep-actions";

const money = (v: string) => (v ? `R$ ${Number(v.replace(",", ".")).toLocaleString("pt-BR", { minimumFractionDigits: 2 })}` : "");

/** Ligar e abrir o WhatsApp: só abre o aplicativo do aparelho, sem mensagem pronta e sem enviar nada. */
export function ContactButtons({ name, phone }: { name: string; phone: string | null }) {
  const digits = (phone ?? "").replace(/[^\d+]/g, "");
  if (!digits) return <span className="text-xs text-muted">sem telefone</span>;
  const chat = waLink(phone, "")?.replace(/\?text=$/, "");
  return (
    <span className="flex flex-wrap gap-2 print:hidden">
      <a href={`tel:${digits}`} aria-label={`Ligar para ${name}`} className={buttonVariants({ variant: "secondary" })}>Ligar</a>
      {chat ? <a href={chat} target="_blank" rel="noreferrer" aria-label={`WhatsApp de ${name}`} className={buttonVariants({ variant: "secondary" })}>WhatsApp</a> : null}
    </span>
  );
}

export function HearingPrepPanel({ eventId, prep, canEdit }: { eventId: string; prep: HearingPrepInput; canEdit: boolean }) {
  const router = useRouter();
  const [draft, setDraft] = React.useState<HearingPrepInput | null>(null);
  const [error, setError] = React.useState<string | null>(null);
  const [pending, start] = React.useTransition();

  const save = (input: HearingPrepInput) => {
    setError(null);
    start(async () => {
      const res = await saveHearingPrepAction(eventId, input).catch(() => null);
      if (!res) return setError("Sem conexão: nada foi salvo. Tente de novo quando houver sinal.");
      if (!res.ok) return setError(Object.values(res.fieldErrors ?? {})[0]?.[0] ?? res.message ?? "Não foi possível salvar.");
      setDraft(null);
      router.refresh();
    });
  };
  const set = (patch: Partial<HearingPrepInput>) => setDraft((d) => (d ? { ...d, ...patch } : d));
  const setWitness = (i: number, patch: Partial<Witness>) => setDraft((d) => (d ? { ...d, witnesses: d.witnesses.map((w, k) => (k === i ? { ...w, ...patch } : w)) } : d));
  const missing = prep.witnesses.filter((w) => !w.confirmed).length;

  if (draft) {
    return (
      <Card>
        <CardHeader title="Anotações da audiência" />
        <CardBody>
          <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); save({ ...draft, witnesses: draft.witnesses.filter((w) => w.name.trim() || w.phone.trim()) }); }}>
            <Field label="Pedidos" htmlFor="prep-claims"><Textarea id="prep-claims" rows={4} maxLength={4000} value={draft.claims} onChange={(e) => set({ claims: e.target.value })} /></Field>
            <Field label="Provas" htmlFor="prep-evidence"><Textarea id="prep-evidence" rows={4} maxLength={4000} value={draft.evidence} onChange={(e) => set({ evidence: e.target.value })} /></Field>
            <Field label="Piso de acordo (R$)" htmlFor="prep-floor"><Input id="prep-floor" inputMode="decimal" maxLength={20} value={draft.settlementFloor} onChange={(e) => set({ settlementFloor: e.target.value })} /></Field>
            <fieldset className="space-y-3">
              <legend className="mb-2 text-sm font-medium">Testemunhas</legend>
              {draft.witnesses.map((w, i) => (
                <div key={i} className="space-y-2 rounded-lg border border-border p-3">
                  <Input aria-label={`Nome da testemunha ${i + 1}`} placeholder="Nome" maxLength={120} value={w.name} onChange={(e) => setWitness(i, { name: e.target.value })} />
                  <Input aria-label={`Telefone da testemunha ${i + 1}`} placeholder="Telefone" type="tel" maxLength={30} value={w.phone} onChange={(e) => setWitness(i, { phone: e.target.value })} />
                  <div className="flex items-center justify-between gap-3">
                    <label className="flex min-h-11 items-center gap-2 text-sm"><input type="checkbox" className="h-5 w-5 accent-primary" checked={w.confirmed} onChange={(e) => setWitness(i, { confirmed: e.target.checked })} />Confirmou presença</label>
                    <Button type="button" variant="ghost" size="sm" onClick={() => set({ witnesses: draft.witnesses.filter((_, k) => k !== i) })}>Remover</Button>
                  </div>
                </div>
              ))}
              {draft.witnesses.length < MAX_WITNESSES ? <Button type="button" variant="secondary" onClick={() => set({ witnesses: [...draft.witnesses, { name: "", phone: "", confirmed: false }] })}>Adicionar testemunha</Button> : null}
            </fieldset>
            {error ? <Alert tone="error">{error}</Alert> : null}
            <div className="flex flex-wrap gap-2">
              <Button type="submit" loading={pending}>Salvar anotações</Button>
              <Button type="button" variant="ghost" onClick={() => { setDraft(null); setError(null); }}>Cancelar</Button>
            </div>
          </form>
        </CardBody>
      </Card>
    );
  }

  const block = (title: string, value: string) => (
    <div>
      <h3 className="text-xs font-medium text-muted">{title}</h3>
      <p className="whitespace-pre-wrap break-words text-sm">{value || "Nada anotado."}</p>
    </div>
  );
  return (
    <>
      <Card>
        <CardHeader title="Testemunhas" description={prep.witnesses.length ? (missing ? `${missing} sem confirmação` : "Todas confirmadas") : "Nenhuma anotada."} />
        {prep.witnesses.length ? (
          <CardBody>
            <ul className="space-y-3">
              {prep.witnesses.map((w, i) => (
                <li key={i} data-confirmed={w.confirmed} className={`space-y-2 rounded-lg border p-3 ${w.confirmed ? "border-border" : "border-danger bg-danger/10"}`}>
                  <p className="break-words font-medium">{w.name}</p>
                  <p className={`text-sm ${w.confirmed ? "text-success" : "font-medium text-danger"}`}>{w.confirmed ? "Confirmou presença" : "Não confirmou"}{w.phone ? <span className="font-normal text-muted"> · {formatPhone(w.phone)}</span> : null}</p>
                  <div className="flex flex-wrap items-center gap-2 print:hidden">
                    <ContactButtons name={w.name} phone={w.phone} />
                    {canEdit ? <Button variant="ghost" disabled={pending} onClick={() => save({ ...prep, witnesses: prep.witnesses.map((x, k) => (k === i ? { ...x, confirmed: !x.confirmed } : x)) })}>{w.confirmed ? "Desfazer confirmação" : "Marcar como confirmada"}</Button> : null}
                  </div>
                </li>
              ))}
            </ul>
          </CardBody>
        ) : null}
      </Card>
      <Card>
        <CardHeader title="Pedidos, provas e acordo" />
        <CardBody className="space-y-3">
          {canEdit ? (
            <div>
              <h3 className="text-xs font-medium text-muted">Piso de acordo</h3>
              <p className="text-lg font-semibold">{money(prep.settlementFloor) || <span className="text-sm font-normal">Não definido.</span>}</p>
            </div>
          ) : null}
          {block("Pedidos", prep.claims)}
          {block("Provas", prep.evidence)}
          {error ? <Alert tone="error">{error}</Alert> : null}
          {canEdit ? <Button className="print:hidden" variant="secondary" onClick={() => { setError(null); setDraft(prep); }}>Editar anotações e testemunhas</Button> : null}
        </CardBody>
      </Card>
    </>
  );
}
