"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import * as React from "react";
import { ActionButton } from "@/components/ui/action-button";
import { Button, buttonVariants as bv } from "@/components/ui/button";
import { normalizeWaId } from "@/lib/whatsapp/phone";
import { acceptProposalAction, convertLeadAction, rejectProposalAction, sendProposalAction } from "./actions";

export type ProposalContext = {
  title: string;
  /** Valor no formato do formulário ("1500,00"). */
  amount: string;
  /** Texto que vai no WhatsApp e no e-mail: o mesmo da tela e do PDF. */
  text: string;
  phone: string | null;
  email: string | null;
  leadId: string;
  clientId: string | null;
  canConvert: boolean;
  canFee: boolean;
  canDocument: boolean;
};

export function ProposalControls({ id, status, context: c }: { id: string; status: string; context: ProposalContext }) {
  const [sending, setSending] = React.useState(false);
  const [already, setAlready] = React.useState(false);
  const [next, setNext] = React.useState(false);

  if (status === "DRAFT") {
    const wa = c.phone ? normalizeWaId(c.phone) : null;
    const markSent = <ActionButton label="Marcar como enviada" size="sm" variant="secondary" action={() => sendProposalAction(id)} />;
    return (
      <div className="flex flex-col items-end gap-2">
        {!already ? <Button size="sm" aria-expanded={sending} onClick={() => setSending((v) => !v)}>Enviar ao cliente</Button> : null}
        {sending ? (
          <div className="flex max-w-xs flex-col items-end gap-2 rounded-md border border-border p-3">
            <div className="flex flex-wrap justify-end gap-2">
              <a href={`/api/crm/propostas/${id}/pdf`} className={bv({ variant: "secondary", size: "sm" })}>Baixar PDF</a>
              {wa ? <a href={`https://wa.me/${wa}?text=${encodeURIComponent(c.text)}`} target="_blank" rel="noreferrer" className={bv({ variant: "secondary", size: "sm" })}>WhatsApp</a> : null}
              {c.email ? <a href={`mailto:${c.email}?subject=${encodeURIComponent(c.title)}&body=${encodeURIComponent(c.text)}`} className={bv({ variant: "secondary", size: "sm" })}>E-mail</a> : null}
            </div>
            <p className="text-right text-xs text-muted">
              {!wa && !c.email ? "Cadastre telefone ou e-mail na oportunidade para enviar direto. " : ""}
              Para mandar o PDF, baixe e anexe na conversa. Depois de enviar, marque a proposta.
            </p>
            {markSent}
          </div>
        ) : null}
        {!sending && !already ? <button type="button" className="text-xs text-muted underline underline-offset-2 hover:text-fg" onClick={() => setAlready(true)}>Já enviei por fora</button> : null}
        {already && !sending ? (
          <div className="flex max-w-xs flex-col items-end gap-2" role="group" aria-label="Confirmar envio">
            <p className="text-right text-xs text-muted">A proposta deixa de poder ser editada.</p>
            <div className="flex gap-2">
              {markSent}
              <Button size="sm" variant="ghost" onClick={() => setAlready(false)}>Voltar</Button>
            </div>
          </div>
        ) : null}
      </div>
    );
  }
  if (status === "SENT")
    return (
      <div className="flex gap-2">
        <ActionButton label="Aceita" size="sm" action={() => acceptProposalAction(id)} onDone={(r) => { if (r.ok) setNext(true); }} />
        <ActionButton label="Recusada" size="sm" variant="secondary" action={() => rejectProposalAction(id)} />
      </div>
    );
  if (status === "ACCEPTED")
    return (
      <>
        <Button size="sm" variant="secondary" onClick={() => setNext(true)}>Próximos passos</Button>
        {next ? <NextSteps context={c} onClose={() => setNext(false)} /> : null}
      </>
    );
  return null;
}

/** Janela que aparece ao aceitar: converter em cliente, lançar o honorário e gerar o contrato. */
function NextSteps({ context: c, onClose }: { context: ProposalContext; onClose: () => void }) {
  const ref = React.useRef<HTMLDialogElement>(null);
  const router = useRouter();
  const titleId = React.useId();
  React.useEffect(() => {
    if (ref.current && !ref.current.open) ref.current.showModal();
  }, []);
  const fee = c.clientId ? `/financeiro/lancamentos/novo?${new URLSearchParams({ cliente: c.clientId, valor: c.amount, descricao: `Honorários — ${c.title}` })}` : "";
  return (
    <dialog ref={ref} aria-labelledby={titleId} onClose={onClose} className="m-auto w-[min(440px,calc(100vw-24px))] rounded-2xl border border-border bg-bg p-0 text-left text-fg shadow-2xl backdrop:bg-black/50">
      <div className="space-y-4 p-5">
        <h2 id={titleId} className="text-base font-semibold">Proposta aceita. E agora?</h2>
        <ol className="space-y-3 text-sm">
          <li>
            <p className="font-medium">1. Converter em cliente</p>
            {c.clientId ? (
              <p className="text-muted">Feito.</p>
            ) : c.canConvert ? (
              <div className="mt-1 space-y-1">
                <ActionButton label="Converter em cliente" size="sm" action={() => convertLeadAction(c.leadId, { document: "", existingClientId: "", openCase: false, caseTitle: "", caseArea: "" })} onDone={() => router.refresh()} />
                <p className="text-xs text-muted">Já é cliente ou quer informar CPF/CNPJ? Feche e use o quadro de conversão ao lado.</p>
              </div>
            ) : <p className="text-muted">Peça a quem pode cadastrar clientes.</p>}
          </li>
          {c.canFee ? (
            <li>
              <p className="font-medium">2. Lançar o honorário</p>
              {fee ? <Link href={fee} className={`${bv({ variant: "secondary", size: "sm" })} mt-1`}>Lançar honorário</Link> : <p className="text-muted">Disponível depois de converter.</p>}
            </li>
          ) : null}
          {c.canDocument ? (
            <li>
              <p className="font-medium">{c.canFee ? "3" : "2"}. Gerar o contrato</p>
              {c.clientId ? <Link href={`/documentos/gerar?cliente=${c.clientId}`} className={`${bv({ variant: "secondary", size: "sm" })} mt-1`}>Gerar contrato</Link> : <p className="text-muted">Disponível depois de converter.</p>}
            </li>
          ) : null}
        </ol>
        <div className="flex justify-end">
          <Button variant="ghost" size="sm" onClick={() => ref.current?.close()}>Fechar</Button>
        </div>
      </div>
    </dialog>
  );
}
