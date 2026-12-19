"use client";

import { useRouter } from "next/navigation";
import * as React from "react";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Field, Input, Textarea } from "@/components/ui/form";
import { refuseAsSignerAction, sendSignatureCodeAction, signAsSignerAction } from "./public-actions";

type Props = { token: string; title: string; office: string; signerName: string; channelHint: string; consentText: string; codeSent: boolean; others: { name: string; signed: boolean }[]; expiresLabel: string | null };

/** Página pública do signatário: ler o PDF, aceitar, receber o código e assinar. */
export function SignPanel({ token, title, office, signerName, channelHint, consentText, codeSent, others, expiresLabel }: Props) {
  const router = useRouter();
  const [pending, start] = React.useTransition();
  const [error, setError] = React.useState<string | null>(null);
  const [info, setInfo] = React.useState<string | null>(null);
  const [typedName, setTypedName] = React.useState("");
  const [accepted, setAccepted] = React.useState(false);
  const [code, setCode] = React.useState("");
  const [sent, setSent] = React.useState(codeSent);
  const [refusing, setRefusing] = React.useState(false);
  const [reason, setReason] = React.useState("");

  const requestCode = () => start(async () => {
    setError(null); setInfo(null);
    if (typedName.trim().length < 3) return setError("Digite seu nome completo antes de pedir o código.");
    if (!accepted) return setError("Marque a ciência e concordância para continuar.");
    const r = await sendSignatureCodeAction(token);
    if (!r.ok) return setError(r.message ?? "Não foi possível enviar o código.");
    setSent(true);
    setInfo(`Enviamos um código de 6 números para ${r.data?.channelHint}. Ele vale por ${r.data?.expiresInMinutes} minutos.`);
  });
  const sign = (e: React.FormEvent) => {
    e.preventDefault();
    start(async () => {
      setError(null);
      const r = await signAsSignerAction(token, { typedName, accepted, code });
      if (!r.ok) return setError(Object.values(r.fieldErrors ?? {})[0]?.[0] ?? r.message ?? "Não foi possível assinar.");
      router.refresh();
    });
  };
  const refuse = () => start(async () => {
    setError(null);
    const r = await refuseAsSignerAction(token, reason);
    if (!r.ok) return setError(r.message ?? "Não foi possível recusar.");
    router.refresh();
  });

  return (
    <div className="flex flex-col gap-4" data-testid="sign-panel">
      <header>
        <h1 className="text-xl font-semibold" data-testid="sign-title">{title}</h1>
        <p className="text-sm text-muted">{office} enviou este documento para <strong>{signerName}</strong> assinar.{expiresLabel ? ` O link vale até ${expiresLabel}.` : ""}</p>
        {others.length > 1 ? <p className="mt-1 text-xs text-muted">Assinam: {others.map((o) => `${o.name}${o.signed ? " (assinou)" : ""}`).join(", ")}.</p> : null}
      </header>
      <iframe title="Documento para assinar" src={`/assinar/${token}/documento`} className="h-[60vh] w-full rounded-lg border border-border bg-white" data-testid="sign-pdf" />
      <p className="text-xs text-muted"><a className="underline" href={`/assinar/${token}/documento`} target="_blank" rel="noopener noreferrer">Abrir o PDF em outra aba</a></p>
      <form className="flex flex-col gap-3 rounded-lg border border-border bg-card p-4" onSubmit={sign}>
        {error ? <Alert tone="error">{error}</Alert> : null}
        {info ? <Alert tone="success">{info}</Alert> : null}
        <Field label="Digite seu nome completo para assinar" htmlFor="sign-name"><Input id="sign-name" value={typedName} onChange={(e) => setTypedName(e.target.value)} maxLength={200} autoComplete="name" /></Field>
        <label className="flex items-start gap-2 text-sm"><input type="checkbox" className="mt-1" checked={accepted} onChange={(e) => setAccepted(e.target.checked)} data-testid="sign-accept" /><span>{consentText}</span></label>
        {!sent ? (
          <div><Button type="button" onClick={requestCode} loading={pending} data-testid="sign-request-code">Receber código por {channelHint}</Button></div>
        ) : (
          <>
            <Field label="Código de 6 números" htmlFor="sign-code"><Input id="sign-code" inputMode="numeric" autoComplete="one-time-code" maxLength={6} value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, ""))} /></Field>
            <div className="flex flex-wrap items-center gap-2">
              <Button type="submit" loading={pending} data-testid="sign-submit">Assinar documento</Button>
              <Button type="button" variant="ghost" onClick={requestCode} loading={pending}>Enviar outro código</Button>
            </div>
          </>
        )}
      </form>
      <div className="text-sm">
        {!refusing ? <button type="button" className="text-muted underline" onClick={() => setRefusing(true)}>Não quero assinar</button> : (
          <div className="flex flex-col gap-2 rounded-lg border border-border p-3">
            <Field label="Motivo (opcional)" htmlFor="sign-reason"><Textarea id="sign-reason" rows={2} value={reason} onChange={(e) => setReason(e.target.value)} maxLength={500} /></Field>
            <div className="flex gap-2"><Button type="button" variant="secondary" onClick={refuse} loading={pending}>Recusar assinatura</Button><Button type="button" variant="ghost" onClick={() => setRefusing(false)}>Voltar</Button></div>
          </div>
        )}
      </div>
    </div>
  );
}
