"use client";

import { useConfirm } from "@/components/ui/confirm-action";
import { useRouter } from "next/navigation";
import Link from "next/link";
import * as React from "react";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Field, Input, Select, Textarea } from "@/components/ui/form";
import { FACE_BAND_LABEL, FACE_LIVENESS_LABEL, faceMatchBand, type FaceLiveness } from "@/lib/signatures/face";
import { SIGNATURE_REMIND_OPTIONS } from "@/lib/signatures/elapsed";
import { OCR_LABEL, SIGNER_STATUS_LABEL } from "@/lib/signatures/legalos-labels";
import { CasePicker } from "@/modules/cases/case-picker";
import { ClientPicker } from "@/modules/clients/client-picker";
import { useRun } from "@/modules/kanban/use-run";
import type { LegalosTrail } from "@/server/services/signature-legalos.service";
import type { IdentityReview } from "@/server/services/signature-identity.service";
import type { WhatsappSetup } from "@/server/services/signature-whatsapp.service";
import { createSignatureTemplatesAction, decideIdentityAction, identityReviewAction, legalosTrailAction, listPdfDocumentsAction, purgeIdentityAction, reissueLegalosAction, sealLegalosAction, syncSignatureTemplatesAction, testLegalosWhatsappAction } from "./actions";
import { SIGNATURE_KINDS, SIGNATURE_KIND_LABEL } from "./schemas";
import { plural } from "@/lib/format/plural";

export type LegalosView = {
  requireIdentity: boolean;
  signers: { id: string; position: number; name: string; status: string; channel: string; hasPhone: boolean; identity: { decision: string; ocrStatus: string } | null }[];
  sequential: boolean;
  expired: boolean;
  expiresLabel: string | null;
  finalDocumentId: string | null;
};

type LinkOut = { signerId: string; name: string; url: string };

function LinksAlert({ links }: { links: LinkOut[] }) {
  if (links.length === 0) return null;
  return (
    <Alert tone="warning">
      <p className="text-sm">Não consegui entregar por e-mail/WhatsApp. Envie você mesmo, só para a própria pessoa (o código de verificação segue pelo canal cadastrado dela):</p>
      <ul className="mt-1 space-y-1" data-testid="legalos-links">
        {links.map((l) => <li key={l.signerId} className="text-xs"><strong>{l.name}:</strong> <input readOnly className="w-full rounded border border-border bg-bg px-1 py-0.5 font-mono" value={l.url} onFocus={(e) => e.currentTarget.select()} aria-label={`Link de ${l.name}`} data-testid="legalos-link" /></li>)}
      </ul>
    </Alert>
  );
}

/** Complementos da linha de um pedido com provider LEGALOS: signatários, validade, PDF selado, reenvio e trilha de evidências. */
export function LegalosRowExtras({ id, status, legalos, canWrite }: { id: string; status: string; legalos: LegalosView; canWrite: boolean }) {
  const run = useRun();
  const [links, setLinks] = React.useState<LinkOut[]>([]);
  const [trail, setTrail] = React.useState<LegalosTrail | null>(null);
  const [trailErr, setTrailErr] = React.useState<string | null>(null);
  const [reviewing, setReviewing] = React.useState(false);
  const pending = status === "PENDING";
  const loadTrail = async () => {
    const r = await legalosTrailAction(id);
    if (r.ok && r.data) { setTrail(r.data); setTrailErr(null); } else setTrailErr(r.message ?? "Não foi possível carregar a trilha.");
  };
  return (
    <div className="mt-1" data-testid="legalos-extras">
      <p className="text-xs text-muted">
        Assinatura LegalOS{legalos.sequential ? " · em ordem" : ""}{legalos.expiresLabel && pending ? ` · vale até ${legalos.expiresLabel}` : ""}
      </p>
      <ul className="mt-0.5 flex flex-wrap gap-x-3 text-xs" data-testid="legalos-signers">
        {legalos.signers.map((s) => <li key={s.id} data-status={s.status}>{s.position}. {s.name}: <span className={s.status === "SIGNED" ? "text-success" : "text-muted"}>{SIGNER_STATUS_LABEL[s.status] ?? s.status}</span>{legalos.requireIdentity ? <span className="text-muted" data-testid="legalos-signer-identity"> · identidade: {s.identity ? (s.identity.decision === "APPROVED" ? "aprovada" : `enviada (${OCR_LABEL[s.identity.ocrStatus] ?? s.identity.ocrStatus})`) : "não enviada"}</span> : null}</li>)}
      </ul>
      {status === "SIGNED" ? (
        <p className="mt-0.5 text-xs">
          {legalos.finalDocumentId
            ? <><Link className="text-primary-text hover:underline" href={`/documentos/${legalos.finalDocumentId}`} data-testid="legalos-sealed-link">Abrir PDF selado (em Documentos)</Link> · </>
            : canWrite ? <><button type="button" className="text-primary-text hover:underline" data-testid="legalos-seal" onClick={() => run.run(() => sealLegalosAction(id), "PDF selado guardado em Documentos.")}>Gerar PDF selado</button> · </> : null}
          <a className="text-primary-text hover:underline" href={`/verificar/${id}`} target="_blank" rel="noopener noreferrer">Página de verificação</a>
        </p>
      ) : null}
      {run.error ? <div className="mt-1"><Alert tone="error">{run.error}</Alert></div> : null}
      {run.done ? <div className="mt-1"><Alert tone="success">{run.done}</Alert></div> : null}
      <LinksAlert links={links} />
      <div className="mt-1 flex flex-wrap items-center gap-2">
        {pending && canWrite ? legalos.signers.filter((s) => s.status === "PENDING").map((s) => (
          <Button key={s.id} type="button" size="sm" variant="ghost" loading={run.pending} disabled={!s.hasPhone} data-testid="legalos-reissue-whatsapp"
            title={s.hasPhone ? "Gera um link novo (o anterior deixa de valer) e manda pelo WhatsApp do escritório." : "Este signatário não tem celular cadastrado."}
            onClick={() => run.run(() => reissueLegalosAction(id, s.id, "WHATSAPP"), `Link novo enviado por WhatsApp a ${s.name}; o anterior deixou de valer.`, (d) => setLinks(d?.links ?? []))}>
            Enviar por WhatsApp{legalos.signers.length > 1 ? ` (${s.name.split(" ")[0]})` : ""}
          </Button>
        )) : null}
        {pending && canWrite ? <Button type="button" size="sm" variant="ghost" loading={run.pending} data-testid="legalos-reissue" onClick={() => run.run(() => reissueLegalosAction(id), "Link reenviado; o anterior deixou de valer.", (d) => setLinks(d?.links ?? []))}>Reenviar link</Button> : null}
        {legalos.requireIdentity && canWrite ? <Button type="button" size="sm" variant="ghost" data-testid="legalos-identity-toggle" onClick={() => setReviewing((x) => !x)}>{reviewing ? "Ocultar conferência de identidade" : "Conferir identidade"}</Button> : null}
        <Button type="button" size="sm" variant="ghost" data-testid="legalos-trail-toggle" onClick={() => (trail ? setTrail(null) : void loadTrail())}>{trail ? "Ocultar trilha" : "Ver trilha de evidências"}</Button>
      </div>
      {reviewing ? <IdentityReviewPanel requestId={id} onLinks={setLinks} /> : null}
      {trailErr ? <Alert tone="error">{trailErr}</Alert> : null}
      {trail ? (
        <div className="mt-1 rounded border border-border p-2 text-xs" data-testid="legalos-trail">
          <p className={trail.chainOk ? "text-success" : "text-danger"}>{trail.chainOk ? "Cadeia de hashes íntegra." : "ATENÇÃO: a cadeia de hashes não confere."}</p>
          <ol className="mt-1 space-y-0.5">{trail.events.map((e) => <li key={e.id}>{new Date(e.at).toLocaleString("pt-BR")} · {e.label}{e.signerName ? ` (${e.signerName})` : ""}{e.ip ? ` · IP ${e.ip}` : ""}</li>)}</ol>
        </div>
      ) : null}
    </div>
  );
}

export function legalosBadge(legalos: LegalosView | null, status: string): string | null {
  if (!legalos) return null;
  if (legalos.expired) return "Expirada";
  return status === "PENDING" ? `Aguardando (${legalos.signers.filter((s) => s.status === "SIGNED").length}/${legalos.signers.length})` : null;
}

const WA_SETTINGS = "/atendimento/configuracoes?aba=conexao#chat-conexao";
const WA_TEMPLATES = "/atendimento/configuracoes?aba=prontas#chat-modelos";
const TPL_LABEL: Record<string, string> = { approved: "aprovado", pending: "aguardando a Meta", rejected: "recusado pela Meta", missing: "ainda não criado" };

/** Passo a passo para o escritório deixar o WhatsApp pronto para mandar link e código de assinatura, e botão de mensagem de teste. */
export function WhatsappGuide({ setup, canManageWhatsapp, canWrite = true }: { setup: WhatsappSetup; canManageWhatsapp: boolean; canWrite?: boolean }) {
  const run = useRun();
  const cfg = (label: string, href: string) => (canManageWhatsapp ? <Link className="underline" href={href}>{label}</Link> : <span>{label} (peça a quem administra o WhatsApp)</span>);
  const meta = setup.provider === "META";
  const tpl = setup.templates;
  let body: React.ReactNode = null;
  if (setup.state === "none") {
    body = (
      <>
        <p className="font-medium">O WhatsApp do escritório ainda não está conectado. Para mandar assinaturas por WhatsApp:</p>
        <ol className="ml-5 list-decimal space-y-0.5" data-testid="wa-guide-steps">
          <li>Abra {cfg("Atendimento → Configurações → Número do WhatsApp", WA_SETTINGS)}.</li>
          <li>Escolha <strong>API oficial da Meta</strong> (recomendada: tem modelos aprovados e não corre risco de banimento) ou <strong>QR-Code</strong> (lê o código com o celular; não é oficial).</li>
          <li>Na API oficial, cole o ID do número, o ID da conta (WABA) e o token da Meta; no QR-Code, leia o código em Aparelhos conectados.</li>
          <li>Volte aqui: este aviso some e aparece o botão de teste.</li>
        </ol>
        <p className="text-xs">Enquanto isso, use <strong>e-mail</strong> como canal dos signatários.</p>
      </>
    );
  } else if (setup.state === "disabled") {
    body = <p>O WhatsApp do escritório está <strong>desligado</strong>. Ligue em {cfg("Atendimento → Configurações", WA_SETTINGS)} para enviar assinaturas por ele. Até lá, use e-mail.</p>;
  } else if (setup.state === "qr_disconnected") {
    body = <p>O WhatsApp por QR-Code está <strong>desconectado</strong> (o celular saiu da sessão). Leia o QR-Code de novo em {cfg("Atendimento → Configurações", WA_SETTINGS)}. Até lá, use e-mail.</p>;
  } else if (meta && tpl && !setup.templatesReady) {
    const need = tpl.link === "missing" || tpl.code === "missing";
    body = (
      <>
        <p className="font-medium">WhatsApp conectado, mas falta o modelo de mensagem aprovado pela Meta.</p>
        <p>A API oficial só deixa o escritório <strong>começar</strong> a conversa com um modelo aprovado; texto livre só funciona se a pessoa escreveu nas últimas 24 horas. Até aprovar, o LegalOS tenta texto e, se falhar, manda por e-mail (quando o signatário tem e-mail).</p>
        <ol className="ml-5 list-decimal space-y-0.5" data-testid="wa-guide-steps">
          <li>Modelo do link: <strong>{TPL_LABEL[tpl.link]}</strong> · Modelo do código: <strong>{TPL_LABEL[tpl.code]}</strong>.</li>
          {canManageWhatsapp && setup.hasWaba && need ? <li>Clique em <em>Criar modelos na Meta</em> (envia os dois para aprovação; costuma levar de alguns minutos a 1 dia).</li> : null}
          {!setup.hasWaba ? <li>Informe o <strong>ID da conta do WhatsApp Business (WABA)</strong> ao conectar o número, em {cfg("Número do WhatsApp", WA_SETTINGS)}.</li> : null}
          <li>Depois da aprovação, clique em <em>Sincronizar modelos</em> (ou em {cfg("Configurações → Modelos", WA_TEMPLATES)}).</li>
        </ol>
        {canManageWhatsapp ? (
          <div className="flex flex-wrap gap-2">
            {setup.hasWaba && need ? <Button type="button" size="sm" variant="secondary" loading={run.pending} data-testid="wa-create-templates" onClick={() => run.run(createSignatureTemplatesAction, "Modelos enviados à Meta. Aguarde a aprovação e sincronize.")}>Criar modelos na Meta</Button> : null}
            <Button type="button" size="sm" variant="ghost" loading={run.pending} data-testid="wa-sync-templates" onClick={() => run.run(syncSignatureTemplatesAction, "Modelos sincronizados.")}>Sincronizar modelos</Button>
          </div>
        ) : null}
      </>
    );
  }
  const tone = body ? "warning" : "success";
  return (
    <div className="space-y-2" data-testid="wa-guide" data-state={body ? setup.state : "ready"}>
      {body ? <Alert tone={tone}><div className="space-y-1.5">{body}</div></Alert> : <Alert tone="success">WhatsApp do escritório pronto{meta ? " (API oficial, modelos aprovados)" : " (QR-Code)"}. Faça um teste antes do primeiro envio real.</Alert>}
      {run.error ? <Alert tone="error">{run.error}</Alert> : null}
      {run.done ? <Alert tone="success">{run.done}</Alert> : null}
      {setup.connected && canWrite ? <WhatsappTest /> : null}
    </div>
  );
}

function WhatsappTest() {
  const run = useRun();
  const [phone, setPhone] = React.useState("");
  const [sent, setSent] = React.useState<string | null>(null);
  return (
    <form className="flex flex-wrap items-end gap-2" data-testid="wa-test" onSubmit={(e) => { e.preventDefault(); setSent(null); run.run(() => testLegalosWhatsappAction(phone), undefined, (d) => setSent(d?.via === "template" ? "Mensagem de teste enviada por modelo aprovado." : "Mensagem de teste enviada.")); }}>
      <Field label="Seu celular com DDD (recebe a mensagem de teste, sem link real)" htmlFor="wa-test-phone"><Input id="wa-test-phone" value={phone} onChange={(e) => setPhone(e.target.value)} maxLength={30} placeholder="11 98765-4321" /></Field>
      <Button type="submit" size="sm" variant="secondary" loading={run.pending} data-testid="wa-test-send">Enviar mensagem de teste</Button>
      <div className="basis-full space-y-1">
        {run.error ? <Alert tone="error" data-testid="wa-test-error">{run.error}</Alert> : null}
        {sent ? <Alert tone="success" data-testid="wa-test-ok">{sent} Confira o celular.</Alert> : null}
      </div>
    </form>
  );
}

type SignerDraft = { name: string; channel: "EMAIL" | "WHATSAPP"; email: string; phone: string; cpf: string };
const emptySigner = (name = ""): SignerDraft => ({ name, channel: "EMAIL", email: "", phone: "", cpf: "" });

/** Pedido de Assinatura LegalOS: escolhe o PDF (de Documentos ou novo), os signatários e as regras. */
export function LegalosSendForm({ clientId, caseId, clientLabel, caseLabel, defaultSigner, defaultDocument, mailDelivers, whatsapp, setup, canManageWhatsapp = false, identityVault = false, ocr = false, retentionDays = 365 }: { clientId?: string; caseId?: string; clientLabel?: string; caseLabel?: string; defaultSigner?: string; defaultDocument?: { id: string; name: string }; mailDelivers: boolean; whatsapp: boolean; setup?: WhatsappSetup; canManageWhatsapp?: boolean; identityVault?: boolean; ocr?: boolean; retentionDays?: number }) {
  const router = useRouter();
  const [pending, start] = React.useTransition();
  const [error, setError] = React.useState<string | null>(null);
  const [done, setDone] = React.useState<string | null>(null);
  const [links, setLinks] = React.useState<LinkOut[]>([]);
  const [notes, setNotes] = React.useState<string[]>([]);
  const [v, setV] = React.useState({ title: defaultDocument?.name.replace(/\.pdf$/i, "") ?? "", kind: "PROCURACAO", sequential: false, requireIdentity: false, shareWithPortal: false, expiresInDays: "15", remindAfterHours: "72", message: "" });
  const [client, setClient] = React.useState({ id: clientId ?? "", label: clientLabel ?? "" });
  const [kase, setKase] = React.useState({ id: caseId ?? "", label: caseLabel ?? "" });
  const [signers, setSigners] = React.useState<SignerDraft[]>([emptySigner(defaultSigner)]);
  const [source, setSource] = React.useState<"existing" | "upload">("existing");
  const [docs, setDocs] = React.useState<{ id: string; name: string }[]>([]);
  const [docId, setDocId] = React.useState("");
  const fileRef = React.useRef<HTMLInputElement>(null);
  const fixed = Boolean(clientId || caseId);

  const defaultDocId = defaultDocument?.id;
  React.useEffect(() => {
    if (!client.id && !kase.id) return;
    let alive = true;
    void listPdfDocumentsAction(kase.id ? { caseId: kase.id } : { clientId: client.id }).then((r) => { if (alive) { const list = r.ok && r.data ? r.data : []; setDocs(list); setDocId(list.some((d) => d.id === defaultDocId) ? defaultDocId! : ""); } });
    return () => { alive = false; };
  }, [client.id, kase.id, defaultDocId]);

  const setSigner = (i: number, patch: Partial<SignerDraft>) => setSigners((all) => all.map((s, j) => (j === i ? { ...s, ...patch } : s)));
  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    setError(null); setDone(null); setLinks([]); setNotes([]);
    const file = fileRef.current?.files?.[0];
    if (source === "existing" && !docId) return setError("Escolha o PDF.");
    if (source === "upload" && !file) return setError("Selecione o PDF.");
    const data = {
      ...v, sequential: v.sequential, requireIdentity: v.requireIdentity, clientId: client.id || undefined, caseId: kase.id || undefined, documentId: source === "existing" ? docId : undefined,
      signers: signers.map((s) => ({ name: s.name, channel: s.channel, email: s.channel === "EMAIL" ? s.email : s.email || undefined, phone: s.channel === "WHATSAPP" ? s.phone : s.phone || undefined, cpf: s.cpf || undefined })),
    };
    const body = new FormData();
    body.set("data", JSON.stringify(data));
    if (source === "upload" && file) body.set("file", file);
    start(async () => {
      try {
        const res = await fetch("/api/assinaturas/legalos", { method: "POST", body });
        const json = (await res.json().catch(() => ({}))) as { error?: string; sentTo?: number; links?: LinkOut[]; notes?: string[] };
        if (!res.ok) return setError(json.error ?? "Não foi possível criar o pedido.");
        setLinks(json.links ?? []);
        setNotes(json.notes ?? []);
        setDone(`Pedido criado. ${json.sentTo ? `Link enviado a ${json.sentTo} ${plural(json.sentTo, "pessoa", "pessoas")}.` : ""}`.trim());
        setV((x) => ({ ...x, title: "" }));
        setSigners([emptySigner()]);
        if (fileRef.current) fileRef.current.value = "";
        router.refresh();
      } catch { setError("Falha de conexão. Tente de novo."); }
    });
  };

  return (
    <>
    <form className="grid gap-3 sm:grid-cols-2" onSubmit={submit} data-testid="legalos-form">
      <div className="sm:col-span-2 space-y-2">
        {!mailDelivers && !whatsapp ? <Alert tone="warning">Falta ligar o WhatsApp para assinaturas (ou o e-mail): sem isso o código não chega a quem assina. {canManageWhatsapp ? <Link className="underline" href={WA_SETTINGS}>Configurar ›</Link> : "Peça a quem administra o escritório."}</Alert> : null}
        {!mailDelivers && whatsapp ? <Alert tone="info">O envio de e-mail não está ativo neste servidor: use WhatsApp como canal dos signatários.</Alert> : null}
        {error ? <Alert tone="error">{error}</Alert> : null}
        {done ? <Alert tone="success">{done}</Alert> : null}
        {notes.length ? <Alert tone="warning"><ul className="list-disc space-y-0.5 pl-4" data-testid="legalos-notes">{notes.map((n, i) => <li key={i}>{n}</li>)}</ul></Alert> : null}
        <LinksAlert links={links} />
      </div>
      <Field label="Nome do documento para assinar" htmlFor="lg-title"><Input id="lg-title" value={v.title} onChange={(e) => setV({ ...v, title: e.target.value })} maxLength={200} placeholder="Ex.: Procuração ad judicia — Maria" /></Field>
      <Field label="Tipo" htmlFor="lg-kind">
        <Select id="lg-kind" value={v.kind} onChange={(e) => setV({ ...v, kind: e.target.value })}>{SIGNATURE_KINDS.map((k) => <option key={k} value={k}>{SIGNATURE_KIND_LABEL[k]}</option>)}</Select>
      </Field>
      {!fixed ? (
        <>
          <Field label="Cliente" htmlFor="lg-client"><ClientPicker id="lg-client" value={client.id} label={client.label} onChange={(id, label) => setClient({ id, label })} /></Field>
          <Field label="Processo (opcional)" htmlFor="lg-case"><CasePicker id="lg-case" value={kase.id} label={kase.label} clientId={client.id || null} onChange={(id, label) => setKase({ id, label })} /></Field>
        </>
      ) : null}
      <fieldset className="sm:col-span-2 rounded border border-border p-3">
        <legend className="px-1 text-xs text-muted">PDF a assinar</legend>
        <div className="flex gap-4 text-sm">
          <label className="flex items-center gap-1"><input type="radio" name="lg-source" checked={source === "existing"} onChange={() => setSource("existing")} />Já está em Documentos</label>
          <label className="flex items-center gap-1"><input type="radio" name="lg-source" checked={source === "upload"} onChange={() => setSource("upload")} />Enviar PDF novo</label>
        </div>
        {source === "existing" ? (
          <div className="mt-2"><Field label="PDF" htmlFor="lg-doc">
            <Select id="lg-doc" value={docId} onChange={(e) => setDocId(e.target.value)}>
              <option value="">{(client.id || kase.id) && docs.length ? "Escolha o PDF…" : "Escolha cliente/processo com PDFs guardados"}</option>
              {(client.id || kase.id ? docs : []).map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}
            </Select>
          </Field>
            <p className="mt-1 text-xs text-muted">Só aparecem PDFs. Para um Word gerado de modelo, abra o documento e use “Gerar PDF para assinar”.</p></div>
        ) : <div className="mt-2"><Field label="Arquivo PDF (até 8 MB)" htmlFor="lg-file"><input id="lg-file" ref={fileRef} type="file" accept="application/pdf" className="text-sm" /></Field></div>}
      </fieldset>
      <div className="sm:col-span-2 space-y-2">
        <p className="text-xs text-muted">Quem vai assinar (o código de verificação vai para o e-mail ou WhatsApp informado — confira que é da própria pessoa)</p>
        {signers.map((s, i) => (
          <div key={i} className="grid gap-2 rounded border border-border p-2 sm:grid-cols-5" data-testid="legalos-signer">
            <Field label={`Nome completo ${i + 1}`} htmlFor={`lg-sn-${i}`}><Input id={`lg-sn-${i}`} value={s.name} onChange={(e) => setSigner(i, { name: e.target.value })} maxLength={200} /></Field>
            <div role="radiogroup" aria-label={`Canal do signatário ${i + 1}`} className="flex flex-col gap-1" data-testid="legalos-channel">
              <span className="text-sm font-medium">Enviar por</span>
              <div className="flex gap-1">
                {(["EMAIL", "WHATSAPP"] as const).map((ch) => {
                  const off = ch === "WHATSAPP" && !whatsapp;
                  const on = s.channel === ch;
                  return (
                    <button key={ch} type="button" role="radio" aria-checked={on} disabled={off} data-testid={`legalos-channel-${ch.toLowerCase()}`}
                      title={off ? "O WhatsApp do escritório não está conectado (veja “Configuração do WhatsApp” no fim do formulário)." : undefined}
                      className={`rounded-md border px-3 py-1.5 text-sm ${on ? "border-primary bg-primary text-white" : "border-border bg-card"} ${off ? "cursor-not-allowed opacity-50" : ""}`}
                      onClick={() => setSigner(i, { channel: ch })}>{ch === "EMAIL" ? "E-mail" : "WhatsApp"}</button>
                  );
                })}
              </div>
            </div>
            {s.channel === "EMAIL"
              ? <Field label="E-mail" htmlFor={`lg-se-${i}`}><Input id={`lg-se-${i}`} type="email" value={s.email} onChange={(e) => setSigner(i, { email: e.target.value })} maxLength={254} /></Field>
              : <Field label="Celular com DDD" htmlFor={`lg-sp-${i}`}><Input id={`lg-sp-${i}`} value={s.phone} onChange={(e) => setSigner(i, { phone: e.target.value })} maxLength={30} /></Field>}
            <Field label={v.requireIdentity ? "CPF (obrigatório)" : "CPF (opcional)"} htmlFor={`lg-sf-${i}`}><Input id={`lg-sf-${i}`} value={s.cpf} onChange={(e) => setSigner(i, { cpf: e.target.value })} maxLength={20} /></Field>
            <div className="flex items-end">{signers.length > 1 ? <Button type="button" size="sm" variant="ghost" onClick={() => setSigners((all) => all.filter((_, j) => j !== i))}>Remover</Button> : null}</div>
          </div>
        ))}
        {signers.length < 10 ? <Button type="button" size="sm" variant="secondary" onClick={() => setSigners((all) => [...all, emptySigner()])}>Adicionar signatário</Button> : null}
      </div>
      <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={v.sequential} onChange={(e) => setV({ ...v, sequential: e.target.checked })} />Assinar em ordem (um de cada vez)</label>
      <div className="sm:col-span-2 text-sm">
        <label className="flex items-center gap-2"><input type="checkbox" checked={v.requireIdentity} disabled={!identityVault} onChange={(e) => setV({ ...v, requireIdentity: e.target.checked })} data-testid="legalos-require-identity" />Exigir documento com foto e selfie (RG/CNH)</label>
        <p className="ml-6 text-xs text-muted">{identityVault
          ? `O signatário envia as fotos; o sistema lê o CPF e o nome do documento por leitura automática e compara com o cadastro, mas a assinatura só conta depois de você conferir as imagens e aprovar. Se o signatário usar a selfie ao vivo, o aparelho dele mede prova de vida e semelhança com o rosto do documento, só como indício; a leitura automática não detecta documento falso. As imagens ficam cifradas e são apagadas em até ${retentionDays} dias após a aprovação.${ocr ? "" : " Atenção: a leitura automática não está disponível; toda conferência ficará como “precisa de revisão”."}`
          : "A conferência de documento com foto ainda não está liberada. Fale com o suporte."}</p>
      </div>
      <label className="flex items-center gap-2 text-sm" title="Exige cliente no pedido. Ao concluir, o PDF selado vai para o portal do cliente e ele é avisado por e-mail (ou WhatsApp)."><input type="checkbox" data-testid="legalos-share-portal" checked={v.shareWithPortal} onChange={(e) => setV({ ...v, shareWithPortal: e.target.checked })} />Compartilhar o PDF selado com o cliente no portal e avisá-lo ao concluir</label>
      <Field label="Link vale por" htmlFor="lg-exp">
        <Select id="lg-exp" value={v.expiresInDays} onChange={(e) => setV({ ...v, expiresInDays: e.target.value })}>{[3, 7, 15, 30, 60].map((d) => <option key={d} value={d}>{d} dias</option>)}</Select>
      </Field>
      <Field label="Lembrar de cobrar após" htmlFor="lg-remind">
        <Select id="lg-remind" value={v.remindAfterHours} onChange={(e) => setV({ ...v, remindAfterHours: e.target.value })}>{SIGNATURE_REMIND_OPTIONS.map((o) => <option key={o.hours} value={o.hours}>{o.label}</option>)}</Select>
      </Field>
      <div className="sm:col-span-2"><Field label="Mensagem junto ao link (opcional)" htmlFor="lg-msg"><Textarea id="lg-msg" rows={2} value={v.message} onChange={(e) => setV({ ...v, message: e.target.value })} maxLength={500} /></Field></div>
      <div className="sm:col-span-2"><Button type="submit" loading={pending} data-testid="legalos-submit">Enviar para assinatura LegalOS</Button></div>
    </form>
    {setup ? (
      <details className="mt-4 rounded-lg border border-border p-3 text-sm" data-testid="wa-setup">
        <summary className="cursor-pointer text-xs font-medium">Configuração do WhatsApp (avisos e teste de envio)</summary>
        <div className="mt-2"><WhatsappGuide setup={setup} canManageWhatsapp={canManageWhatsapp} /></div>
      </details>
    ) : null}
    </>
  );
}

export const LEGALOS_NOTE = "O cliente recebe um link e um código por e-mail ou WhatsApp. Guardamos o registro de quando e como assinou e o PDF final protegido contra alteração. Assinatura eletrônica simples (Lei 14.063/2020), sem certificado ICP-Brasil.";


/** Revisão do advogado: resultado do OCR (CPF e nome), imagens sob demanda, aprovar ou reprovar. A decisão é sempre de uma pessoa. */
function IdentityReviewPanel({ requestId, onLinks }: { requestId: string; onLinks: (l: LinkOut[]) => void }) {
  const confirm = useConfirm();
  const run = useRun();
  const [data, setData] = React.useState<IdentityReview | null>(null);
  const [err, setErr] = React.useState<string | null>(null);
  const [shown, setShown] = React.useState<Record<string, boolean>>({});
  const [confirmed, setConfirmed] = React.useState<Record<string, boolean>>({});
  const [notes, setNotes] = React.useState<Record<string, string>>({});
  const [info, setInfo] = React.useState<string | null>(null);
  const load = React.useCallback(async () => {
    const r = await identityReviewAction(requestId);
    if (r.ok && r.data) { setData(r.data); setErr(null); } else setErr(r.message ?? "Não foi possível carregar a conferência.");
  }, [requestId]);
  React.useEffect(() => {
    let alive = true;
    void identityReviewAction(requestId).then((r) => { if (!alive) return; if (r.ok && r.data) setData(r.data); else setErr(r.message ?? "Não foi possível carregar a conferência."); });
    return () => { alive = false; };
  }, [requestId]);
  const decide = (checkId: string, decision: "APPROVED" | "REJECTED") => run.run(
    () => decideIdentityAction(checkId, { decision, confirmedViewing: confirmed[checkId] === true, note: notes[checkId] ?? "" }),
    decision === "APPROVED" ? "Identidade aprovada." : undefined,
    (d) => {
      onLinks(d?.reissued?.links ?? []);
      setInfo(decision === "APPROVED" ? null : `Identidade reprovada: a assinatura dessa pessoa foi anulada e o link anterior deixou de valer. ${d?.reissued?.sent ? "Um novo link foi enviado." : d?.reissued?.links.length ? "Envie o novo link abaixo." : "Use “Reenviar link” para mandar um novo."}`);
      void load();
    },
  );
  return (
    <div className="mt-1 rounded border border-border p-2 text-xs" data-testid="legalos-identity-panel">
      <p className="text-muted">A leitura automática só compara o CPF e o nome do documento com o cadastro. Ela não confirma que o documento é verdadeiro nem que o rosto da selfie é o do documento: quem decide é você, olhando as imagens.</p>
      {err ? <Alert tone="error">{err}</Alert> : null}
      {run.error ? <Alert tone="error">{run.error}</Alert> : null}
      {run.done ? <Alert tone="success">{run.done}</Alert> : null}
      {info ? <Alert tone="info">{info}</Alert> : null}
      {data?.signers.map((s) => (
        <div key={s.signerId} className="mt-2" data-testid="legalos-identity-signer">
          <p className="font-medium">{s.name}{s.cpfMasked ? ` · CPF cadastrado ${s.cpfMasked}` : ""}</p>
          {s.checks.length === 0 ? <p className="text-muted">Ainda não enviou documento e selfie.</p> : null}
          {s.checks.map((c) => (
            <div key={c.id} className="mt-1 rounded border border-border p-2" data-testid="legalos-identity-check" data-decision={c.decision} data-ocr={c.ocrStatus}>
              <p>
                <span className={c.ocrStatus === "MATCH" ? "text-success" : "text-danger"} data-testid="identity-ocr-label">{c.ocrLabel}</span>
                {" · "}CPF {c.cpfMatch ? "confere" : c.cpfRead ? "lido, mas diferente do cadastro" : "não lido"} · nome {c.nameMatch ? "confere" : `${c.nameScore}% encontrado`}
                {" · "}envio {c.attempt} em {new Date(c.createdAt).toLocaleString("pt-BR")} · <strong data-testid="identity-decision">{c.decisionLabel}</strong>
              </p>
              <p className="text-muted" data-testid="identity-face" data-liveness={c.face.liveness} data-match={c.face.matchScore ?? ""}>
                Sugestão da máquina (só indício, quem decide é você): {FACE_LIVENESS_LABEL[c.face.liveness as FaceLiveness] ?? c.face.liveness}
                {c.face.liveness === "SKIPPED" ? "" : ` · ${FACE_BAND_LABEL[faceMatchBand(c.face.matchScore)]}${c.face.matchScore != null ? ` (${c.face.matchScore}/100)` : ""}`}
              </p>
              {c.decisionNote ? <p className="text-muted">Observação: {c.decisionNote}</p> : null}
              {c.purged ? <p className="text-muted">Imagens apagadas (hashes e resultado ficam registrados).</p> : (
                <>
                  {shown[c.id] ? (
                    <div className="mt-1 flex flex-wrap gap-2">
                      {c.files.map((f) => (
                        <figure key={f.id} className="w-40">
                          {/* eslint-disable-next-line @next/next/no-img-element */}
                          <a href={`/api/assinaturas/legalos/identidade/${f.id}`} target="_blank" rel="noopener noreferrer"><img src={`/api/assinaturas/legalos/identidade/${f.id}`} alt={f.label} className="h-28 w-40 rounded border border-border object-cover" /></a>
                          <figcaption className="text-muted">{f.label}</figcaption>
                        </figure>
                      ))}
                    </div>
                  ) : <Button type="button" size="sm" variant="secondary" data-testid="identity-open-images" onClick={() => setShown((x) => ({ ...x, [c.id]: true }))}>Abrir imagens</Button>}
                  <p className="mt-1 text-muted">Guardadas cifradas até {new Date(c.retainUntil).toLocaleDateString("pt-BR")}.</p>
                  {c.decision === "PENDING" ? (
                    <div className="mt-1 space-y-1">
                      <label className="flex items-start gap-2"><input type="checkbox" className="mt-0.5" checked={confirmed[c.id] === true} onChange={(e) => setConfirmed((x) => ({ ...x, [c.id]: e.target.checked }))} data-testid="identity-confirm" />Conferi que o documento está legível e é o da pessoa, e que o rosto da selfie é o do documento.</label>
                      <Textarea rows={2} value={notes[c.id] ?? ""} onChange={(e) => setNotes((x) => ({ ...x, [c.id]: e.target.value }))} maxLength={500} placeholder="Observação (obrigatória para reprovar)" aria-label="Observação da conferência" />
                      <div className="flex flex-wrap gap-2">
                        <Button type="button" size="sm" loading={run.pending} data-testid="identity-approve" onClick={() => decide(c.id, "APPROVED")}>Aprovar identidade</Button>
                        <Button type="button" size="sm" variant="secondary" loading={run.pending} data-testid="identity-reject" onClick={() => decide(c.id, "REJECTED")}>Reprovar</Button>
                      </div>
                    </div>
                  ) : null}
                  <button type="button" className="mt-1 text-primary-text hover:underline" data-testid="identity-purge" onClick={async () => { if (await confirm.ask("Apagar as imagens agora?", "Apagar imagens", "Isso não pode ser desfeito. O resultado, a decisão e os hashes continuam registrados.")) run.run(() => purgeIdentityAction(c.id), "Imagens apagadas.", () => void load()); }}>Apagar imagens agora</button>
                </>
              )}
            </div>
          ))}
        </div>
      ))}
      {confirm.dialog}
    </div>
  );
}
