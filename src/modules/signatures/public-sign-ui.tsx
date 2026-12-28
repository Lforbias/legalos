"use client";

import { useRouter } from "next/navigation";
import * as React from "react";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Field, Input, Textarea } from "@/components/ui/form";
import type { FaceReport } from "@/lib/signatures/face";
import { FaceCapture, type FaceResult } from "./face-capture";
import { refuseAsSignerAction, sendSignatureCodeAction, signAsSignerAction } from "./public-actions";

export type IdentityProps = { notice: string; submitted: boolean; retentionDays: number };
type Props = { identity?: IdentityProps; token: string; title: string; office: string; signerName: string; channelHint: string; consentText: string; codeSent: boolean; others: { name: string; signed: boolean }[]; expiresLabel: string | null };

/** Página pública do signatário: ler o PDF, aceitar, receber o código e assinar. */
export function SignPanel({ identity, token, title, office, signerName, channelHint, consentText, codeSent, others, expiresLabel }: Props) {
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

  const [idSent, setIdSent] = React.useState(identity?.submitted ?? false);
  const needsId = Boolean(identity) && !idSent;
  const requestCode = () => start(async () => {
    setError(null); setInfo(null);
    if (needsId) return setError("Envie a foto do documento e a selfie antes de continuar.");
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
      {identity ? <IdentityStep token={token} notice={identity.notice} done={idSent} onDone={() => { setIdSent(true); setError(null); }} /> : null}
      <h2 className="text-base font-semibold">{identity ? "2. Leia o documento" : "1. Leia o documento"}</h2>
      <iframe title="Documento para assinar" src={`/assinar/${token}/documento`} className="h-[60vh] w-full rounded-lg border border-border bg-white" data-testid="sign-pdf" />
      <p className="text-xs text-muted"><a className="underline" href={`/assinar/${token}/documento`} target="_blank" rel="noopener noreferrer">Abrir o PDF em outra aba</a></p>
      <form className="flex flex-col gap-3 rounded-lg border border-border bg-card p-4" onSubmit={sign}>
        <h2 className="text-base font-semibold">{identity ? "3. Assine" : "2. Assine"}</h2>
        {error ? <Alert tone="error">{error}</Alert> : null}
        {info ? <Alert tone="success">{info}</Alert> : null}
        <Field label="Digite seu nome completo para assinar" htmlFor="sign-name"><Input id="sign-name" value={typedName} onChange={(e) => setTypedName(e.target.value)} maxLength={200} autoComplete="name" /></Field>
        <label className="flex items-start gap-2 text-sm"><input type="checkbox" className="mt-1" checked={accepted} onChange={(e) => setAccepted(e.target.checked)} data-testid="sign-accept" /><span>{consentText}</span></label>
        {!sent ? (
          <div>
            <Button type="button" onClick={requestCode} loading={pending} disabled={needsId} data-testid="sign-request-code">Receber código por {channelHint}</Button>
            {needsId ? <p className="mt-2 text-sm text-muted" data-testid="sign-missing">Falta o passo 1: envie a foto do documento e a selfie. <a className="underline" href="#passo-foto">Ir para o passo da foto</a></p> : null}
          </div>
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

/** Reduz a foto no próprio navegador (lado maior 1800 px, JPEG): o celular costuma gerar 5–10 MB e o servidor aceita até 3 MB por imagem. */
async function shrink(file: File): Promise<File> {
  try {
    const bmp = await createImageBitmap(file);
    const scale = Math.min(1, 1800 / Math.max(bmp.width, bmp.height));
    const canvas = document.createElement("canvas");
    canvas.width = Math.round(bmp.width * scale);
    canvas.height = Math.round(bmp.height * scale);
    const ctx = canvas.getContext("2d");
    if (!ctx) return file;
    ctx.drawImage(bmp, 0, 0, canvas.width, canvas.height);
    const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/jpeg", 0.88));
    return blob ? new File([blob], "foto.jpg", { type: "image/jpeg" }) : file;
  } catch { return file; }
}

/** Etapa opcional (pedido com "exigir documento"): foto do RG/CNH (frente e verso) e selfie, com aviso de privacidade. */
function IdentityStep({ token, notice, done, onDone }: { token: string; notice: string; done: boolean; onDone: () => void }) {
  const [busy, setBusy] = React.useState(false);
  const [err, setErr] = React.useState<string | null>(null);
  const [accepted, setAccepted] = React.useState(false);
  const front = React.useRef<HTMLInputElement>(null);
  const back = React.useRef<HTMLInputElement>(null);
  const selfie = React.useRef<HTMLInputElement>(null);
  const [replace, setReplace] = React.useState(false);
  const [docFile, setDocFile] = React.useState<File | null>(null);
  const [face, setFace] = React.useState<FaceResult | null>(null);
  const [gallery, setGallery] = React.useState(false);

  const upload = async () => {
    setErr(null);
    const f = front.current?.files?.[0];
    const s = face?.selfie ?? selfie.current?.files?.[0];
    const b = back.current?.files?.[0];
    if (!f) return setErr("Escolha a foto da frente do documento.");
    if (!s) return setErr("Faça a selfie ao vivo ou escolha uma foto.");
    if (!accepted) return setErr("Marque que leu o aviso para enviar.");
    setBusy(true);
    try {
      const body = new FormData();
      body.set("front", await shrink(f));
      if (b) body.set("back", await shrink(b));
      body.set("selfie", await shrink(s));
      if (face) body.set("face", JSON.stringify(face.report satisfies FaceReport));
      body.set("accepted", "true");
      const res = await fetch(`/assinar/${token}/identidade`, { method: "POST", body });
      const json = (await res.json().catch(() => ({}))) as { error?: string };
      if (!res.ok) return setErr(json.error ?? "Não foi possível enviar as imagens.");
      setReplace(false);
      onDone();
    } catch { setErr("Falha de conexão. Tente de novo."); } finally { setBusy(false); }
  };

  if (done && !replace) {
    return (
      <section id="passo-foto" className="rounded-lg border border-border bg-card p-4 text-sm" data-testid="identity-done">
        <p><strong>Documento e selfie recebidos.</strong> O escritório vai conferir antes de a sua assinatura valer. Agora leia o documento e assine, abaixo.</p>
        <button type="button" className="mt-1 text-xs text-muted underline" onClick={() => setReplace(true)}>Enviar outras fotos</button>
      </section>
    );
  }
  return (
    <section id="passo-foto" className="flex flex-col gap-3 rounded-lg border border-border bg-card p-4" data-testid="identity-step">
      <h2 className="text-base font-semibold">1. Confirme sua identidade</h2>
      <p className="text-xs text-muted">Passo pedido pelo escritório antes da assinatura. Fotos em JPEG ou PNG, com boa luz, sem reflexo e com o texto legível.</p>
      {err ? <Alert tone="error">{err}</Alert> : null}
      <Field label="Frente do RG ou CNH" htmlFor="id-front"><input id="id-front" ref={front} type="file" accept="image/jpeg,image/png" capture="environment" className="text-sm" onChange={(e) => { setDocFile(e.target.files?.[0] ?? null); setFace(null); }} /></Field>
      <Field label="Verso do documento (se tiver)" htmlFor="id-back"><input id="id-back" ref={back} type="file" accept="image/jpeg,image/png" capture="environment" className="text-sm" /></Field>
      <div className="flex flex-col gap-2" data-testid="identity-selfie">
        <span className="text-sm font-medium">Selfie (seu rosto, sem óculos escuros ou boné)</span>
        {!gallery ? (
          docFile ? (
            <>
              <FaceCapture documentFile={docFile} onResult={setFace} onUnavailable={() => setGallery(true)} />
              <button type="button" className="self-start text-xs text-muted underline" onClick={() => { setGallery(true); setFace(null); }} data-testid="identity-use-gallery">Prefiro enviar uma foto da galeria</button>
            </>
          ) : <p className="text-xs text-muted">Escolha primeiro a foto da frente do documento: a selfie ao vivo é comparada com ela.</p>
        ) : null}
        <div className={gallery ? "flex flex-col gap-1" : "hidden"}>
          <Field label="Foto do seu rosto" htmlFor="id-selfie"><input id="id-selfie" ref={selfie} type="file" accept="image/jpeg,image/png" capture="user" className="text-sm" /></Field>
          <button type="button" className="self-start text-xs text-muted underline" onClick={() => setGallery(false)}>Voltar para a selfie ao vivo</button>
        </div>
      </div>
      <label className="flex items-start gap-2 text-xs"><input type="checkbox" className="mt-0.5" checked={accepted} onChange={(e) => setAccepted(e.target.checked)} data-testid="identity-accept" /><span>{notice}</span></label>
      <div><Button type="button" onClick={upload} loading={busy} data-testid="identity-submit">Enviar documento e selfie</Button></div>
    </section>
  );
}
