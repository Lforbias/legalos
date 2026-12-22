"use client";

import Link from "next/link";
import * as React from "react";
import { Alert } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Field, Input, Select, Textarea } from "@/components/ui/form";
import { SIGNATURE_REMIND_OPTIONS } from "@/lib/signatures/elapsed";
import { CasePicker } from "@/modules/cases/case-picker";
import { ClientPicker } from "@/modules/clients/client-picker";
import { useRun } from "@/modules/kanban/use-run";
import { createSignatureAction, remindSignatureAction, resendSignatureAction, resolveSignatureAction, saveSignedDocumentAction, syncSignatureAction } from "./actions";
import { LegalosRowExtras, legalosBadge, type LegalosView } from "./legalos-ui";
import { SIGNATURE_KINDS, SIGNATURE_KIND_LABEL } from "./schemas";

export type SignatureView = {
  id: string;
  title: string;
  kind: string;
  signerName: string;
  signerEmail: string | null;
  signerPhone: string | null;
  documentUrl: string | null;
  signedUrl: string | null;
  signedDocumentId: string | null;
  provider: string;
  status: "PENDING" | "SIGNED" | "REFUSED" | "CANCELED";
  sentLabel: string; // "05/12/2026 14:30"
  elapsed: string; // "há 3 dias"
  dueLabel: string | null; // "cobrar em 5 h" / "prazo de cobrança passou há 2 dias"
  tone: "ok" | "late" | "very-late";
  remindersCount: number;
  legalos: LegalosView | null;
  client: { id: string; name: string } | null;
  case: { id: string; title: string; number: string | null } | null;
};

const STATUS_BADGE = { PENDING: "warning", SIGNED: "success", REFUSED: "danger", CANCELED: "neutral" } as const;
const STATUS_TEXT = { PENDING: "Aguardando assinatura", SIGNED: "Assinada", REFUSED: "Recusada", CANCELED: "Cancelada" } as const;

export function SignatureForm({ clientId, caseId, clientLabel, caseLabel, defaultSigner }: { clientId?: string; caseId?: string; clientLabel?: string; caseLabel?: string; defaultSigner?: string }) {
  const run = useRun();
  const [v, setV] = React.useState({ title: "", kind: "PROCURACAO", signerName: defaultSigner ?? "", signerEmail: "", signerPhone: "", documentUrl: "", remindAfterHours: "72", notes: "" });
  const [client, setClient] = React.useState({ id: clientId ?? "", label: clientLabel ?? "" });
  const [kase, setKase] = React.useState({ id: caseId ?? "", label: caseLabel ?? "" });
  const fixed = Boolean(clientId || caseId);
  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    run.run(() => createSignatureAction({ ...v, clientId: client.id, caseId: kase.id }), "Pedido registrado. Ele aparece na lista abaixo e no alerta se passar do prazo.", () => setV({ ...v, title: "", documentUrl: "", notes: "" }));
  };
  return (
    <form className="grid gap-3 sm:grid-cols-2" onSubmit={submit} data-testid="signature-form">
      <div className="sm:col-span-2">{run.error ? <Alert tone="error">{run.error}</Alert> : null}{run.done ? <Alert tone="success">{run.done}</Alert> : null}</div>
      <Field label="Documento" htmlFor="sig-title"><Input id="sig-title" value={v.title} onChange={(e) => setV({ ...v, title: e.target.value })} maxLength={200} placeholder="Ex.: Procuração ad judicia — Maria" /></Field>
      <Field label="Tipo" htmlFor="sig-kind">
        <Select id="sig-kind" value={v.kind} onChange={(e) => setV({ ...v, kind: e.target.value })}>
          {SIGNATURE_KINDS.map((k) => <option key={k} value={k}>{SIGNATURE_KIND_LABEL[k]}</option>)}
        </Select>
      </Field>
      {!fixed ? (
        <>
          <Field label="Cliente" htmlFor="sig-client"><ClientPicker id="sig-client" value={client.id} label={client.label} onChange={(id, label) => setClient({ id, label })} /></Field>
          <Field label="Processo (opcional)" htmlFor="sig-case"><CasePicker id="sig-case" value={kase.id} label={kase.label} clientId={client.id || null} onChange={(id, label) => setKase({ id, label })} /></Field>
        </>
      ) : null}
      <Field label="Quem vai assinar" htmlFor="sig-signer"><Input id="sig-signer" value={v.signerName} onChange={(e) => setV({ ...v, signerName: e.target.value })} maxLength={200} /></Field>
      <Field label="E-mail do signatário (opcional)" htmlFor="sig-email"><Input id="sig-email" type="email" value={v.signerEmail} onChange={(e) => setV({ ...v, signerEmail: e.target.value })} maxLength={254} /></Field>
      <Field label="Telefone (opcional)" htmlFor="sig-phone"><Input id="sig-phone" value={v.signerPhone} onChange={(e) => setV({ ...v, signerPhone: e.target.value })} maxLength={30} /></Field>
      <Field label="Link do documento enviado (opcional)" htmlFor="sig-url"><Input id="sig-url" value={v.documentUrl} onChange={(e) => setV({ ...v, documentUrl: e.target.value })} maxLength={1000} placeholder="https://…" /></Field>
      <Field label="Cobrar se não assinar em" htmlFor="sig-remind">
        <Select id="sig-remind" value={v.remindAfterHours} onChange={(e) => setV({ ...v, remindAfterHours: e.target.value })}>
          {SIGNATURE_REMIND_OPTIONS.map((o) => <option key={o.hours} value={o.hours}>{o.label}</option>)}
        </Select>
      </Field>
      {/* na aba Documentos do processo não há campo de observação: anotações vão no histórico */}
      {caseId ? null : <div className="sm:col-span-2"><Field label="Observações (opcional)" htmlFor="sig-notes"><Textarea id="sig-notes" rows={2} value={v.notes} onChange={(e) => setV({ ...v, notes: e.target.value })} maxLength={2000} /></Field></div>}
      <div className="sm:col-span-2"><Button type="submit" loading={run.pending}>Registrar envio para assinatura</Button></div>
    </form>
  );
}

function Row({ r, canWrite }: { r: SignatureView; canWrite: boolean }) {
  const run = useRun();
  const [signing, setSigning] = React.useState(false);
  const [link, setLink] = React.useState("");
  const pending = r.status === "PENDING";
  return (
    <li className="py-3" data-testid="signature-row" data-status={r.status} data-tone={r.tone}>
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <p className="text-sm font-medium">{r.documentUrl ? <a href={r.documentUrl} target="_blank" rel="noopener noreferrer" className="text-primary-text hover:underline">{r.title}</a> : r.title}</p>
          <p className="text-xs text-muted">
            {SIGNATURE_KIND_LABEL[r.kind as keyof typeof SIGNATURE_KIND_LABEL] ?? "Documento"} · {r.signerName}
            {r.client ? <> · <Link className="hover:underline" href={`/clientes/${r.client.id}`}>{r.client.name}</Link></> : null}
            {r.case ? <> · <Link className="hover:underline" href={`/processos/${r.case.id}`}>{r.case.number ?? r.case.title}</Link></> : null}
          </p>
          <p className="mt-0.5 text-xs text-muted" data-testid="signature-elapsed">Enviado em {r.sentLabel} ({r.elapsed}){r.remindersCount ? ` · cobrado ${r.remindersCount}x` : ""}{pending && r.dueLabel ? ` · ${r.dueLabel}` : ""}</p>
          {r.signedUrl ? <p className="mt-0.5 text-xs"><a href={r.signedUrl} target="_blank" rel="noopener noreferrer" className="text-primary-text hover:underline">Abrir documento assinado</a></p> : null}
          {r.status === "SIGNED" && r.provider === "ASSINA_AI" ? <p className="mt-0.5 text-xs"><a href={`/api/assinaturas/${r.id}/assinado`} target="_blank" rel="noopener noreferrer" className="text-primary-text hover:underline" data-testid="signed-pdf-link">Abrir PDF assinado (Assina AI)</a></p> : null}
          {r.status === "SIGNED" && r.provider === "ASSINA_AI" ? (
            r.signedDocumentId
              ? <p className="mt-0.5 text-xs text-muted" data-testid="signed-saved">Guardado na pasta do cliente: <Link className="text-primary-text hover:underline" href={`/documentos/${r.signedDocumentId}`}>abrir documento</Link></p>
              : <p className="mt-0.5 text-xs text-muted" data-testid="signed-not-saved">O PDF assinado ainda não está na pasta do cliente.</p>
          ) : null}
          {r.provider === "ASSINA_AI" ? <p className="mt-0.5 text-xs text-muted">Enviado pelo Assina AI</p> : null}
          {r.legalos ? <LegalosRowExtras id={r.id} status={r.status} legalos={r.legalos} canWrite={canWrite} /> : null}
        </div>
        <Badge tone={pending && r.tone !== "ok" ? "danger" : STATUS_BADGE[r.status]}>{pending && r.tone !== "ok" ? "Atrasada: cobrar" : legalosBadge(r.legalos, r.status) ?? STATUS_TEXT[r.status]}</Badge>
      </div>
      {run.error ? <div className="mt-2"><Alert tone="error">{run.error}</Alert></div> : null}
      {r.status === "SIGNED" && r.provider === "ASSINA_AI" && !r.signedDocumentId && canWrite && (r.client || r.case) ? (
        <div className="mt-2">
          <Button type="button" size="sm" variant="secondary" loading={run.pending} data-testid="save-signed" onClick={() => run.run(() => saveSignedDocumentAction(r.id), "PDF assinado guardado na pasta do cliente.")}>Salvar na pasta do cliente</Button>
        </div>
      ) : null}
      {pending && canWrite ? (
        <div className="mt-2 flex flex-wrap items-center gap-2">
          {r.legalos ? null : <Button type="button" size="sm" variant="secondary" onClick={() => setSigning((s) => !s)}>Marcar como assinada</Button>}
          {r.provider === "ASSINA_AI" ? (
            <>
              <Button type="button" size="sm" variant="ghost" loading={run.pending} onClick={() => run.run(() => resendSignatureAction(r.id), "Link reenviado ao signatário.")}>Reenviar link</Button>
              <Button type="button" size="sm" variant="ghost" loading={run.pending} onClick={() => run.run(() => syncSignatureAction(r.id), "Conferido no Assina AI.")}>Conferir agora</Button>
            </>
          ) : null}
          <Button type="button" size="sm" variant="ghost" loading={run.pending} onClick={() => run.run(() => remindSignatureAction(r.id), "Cobrança registrada.")}>Cobrei de novo</Button>
          {r.legalos ? null : <Button type="button" size="sm" variant="ghost" loading={run.pending} onClick={() => run.run(() => resolveSignatureAction(r.id, { outcome: "REFUSED" }))}>Foi recusada</Button>}
          <Button type="button" size="sm" variant="ghost" loading={run.pending} onClick={() => run.run(() => resolveSignatureAction(r.id, { outcome: "CANCELED" }))}>Cancelar</Button>
        </div>
      ) : null}
      {signing ? (
        <form className="mt-2 flex flex-wrap items-end gap-2" onSubmit={(e) => { e.preventDefault(); run.run(() => resolveSignatureAction(r.id, { outcome: "SIGNED", signedUrl: link }), undefined, () => setSigning(false)); }}>
          <Field label="Link do documento assinado (opcional)" htmlFor={`sig-signed-${r.id}`}><Input id={`sig-signed-${r.id}`} value={link} onChange={(e) => setLink(e.target.value)} maxLength={1000} placeholder="https://…" /></Field>
          <Button type="submit" size="sm" loading={run.pending}>Confirmar assinada</Button>
        </form>
      ) : null}
    </li>
  );
}

export function SignatureList({ rows, canWrite, empty }: { rows: SignatureView[]; canWrite: boolean; empty?: string }) {
  if (rows.length === 0) return <p className="text-sm text-muted">{empty ?? "Nenhum pedido de assinatura."}</p>;
  return <ul className="divide-y divide-border">{rows.map((r) => <Row key={r.id} r={r} canWrite={canWrite} />)}</ul>;
}
