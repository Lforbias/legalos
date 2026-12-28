import type { Metadata } from "next";
import { Brand } from "@/components/layout/brand";
import { buttonVariants } from "@/components/ui/button";
import { SignPanel } from "@/modules/signatures/public-sign-ui";
import { openPublicLink } from "@/server/services/signature-legalos.service";
import { getRequestMeta } from "@/server/session";

export const metadata: Metadata = { title: "Assinar documento", robots: { index: false, follow: false }, referrer: "no-referrer" };
export const dynamic = "force-dynamic";

const MESSAGES: Record<string, { title: string; text: string }> = {
  invalid: { title: "Link inválido", text: "Este link não é mais válido. Ele pode ter sido substituído por um mais recente. Peça um novo link ao escritório." },
  expired: { title: "Prazo encerrado", text: "O prazo para assinar este documento acabou. Peça ao escritório para enviar um novo pedido." },
  canceled: { title: "Pedido cancelado", text: "O escritório cancelou este pedido de assinatura. Nenhuma ação é necessária." },
  refused: { title: "Assinatura recusada", text: "Este pedido foi encerrado porque a assinatura foi recusada." },
  waiting_turn: { title: "Ainda não é a sua vez", text: "Este documento é assinado em ordem. Você receberá o link para assinar assim que quem vem antes assinar." },
};

export default async function SignPage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  let view;
  try { view = await openPublicLink(token, await getRequestMeta()); } catch { view = { state: "invalid" as const }; }
  const done = view.state === "signed" || view.state === "completed";
  const msg = MESSAGES[view.state];
  return (
    <main className="mx-auto flex min-h-screen max-w-3xl flex-col gap-4 px-4 py-8" data-testid="assinar-page" data-state={view.state}>
      <div className="flex items-center justify-between"><Brand /><span className="text-xs text-muted">Assinatura eletrônica</span></div>
      {view.state === "ready" ? (
        <SignPanel identity={view.identity ? { notice: view.identity.notice, submitted: view.identity.submitted, retentionDays: view.identity.retentionDays } : undefined} token={token} title={view.title ?? "Documento"} office={view.office ?? ""} signerName={view.signerName ?? ""} channelHint={view.channelHint ?? ""} consentText={view.consentText ?? ""} codeSent={Boolean(view.codeSent)} others={view.others ?? []} expiresLabel={view.expiresAt ? view.expiresAt.toLocaleDateString("pt-BR", { timeZone: "America/Sao_Paulo" }) : null} />
      ) : done ? (
        <section className="rounded-lg border border-border bg-card p-6 text-center" data-testid="assinar-done">
          <h1 className="text-xl font-semibold">{view.state === "completed" ? "Documento assinado por todos" : "Sua assinatura foi registrada"}</h1>
          <p className="mt-2 text-sm text-muted">{view.title} — {view.office}</p>
          {view.awaitingReview ? <p className="mt-3 rounded border border-border p-2 text-sm" data-testid="assinar-awaiting-review">O escritório ainda vai conferir seu documento e sua selfie. A assinatura só vale depois dessa conferência; se for preciso enviar de novo, você receberá um novo link.</p> : null}
          <p className="mt-3 text-sm">{view.state === "completed" ? "Todas as assinaturas foram coletadas. O escritório guarda o PDF com o certificado de conclusão." : "Quando todos assinarem, o escritório guarda o PDF com o certificado de conclusão. Volte a este mesmo link para baixar sua cópia (disponível por 30 dias)."}</p>
          {view.copyReady ? (
            <p className="mt-4"><a className={buttonVariants({})} href={`/assinar/${token}/copia`} data-testid="assinar-download">Baixar minha cópia</a></p>
          ) : view.state === "completed" ? <p className="mt-3 text-sm text-muted">Sua cópia ainda não está disponível por este link. Tente de novo em alguns minutos ou peça ao escritório.</p> : null}
          {view.verifyId ? <p className="mt-4 text-sm"><a className="text-primary-text underline" href={`/verificar/${view.verifyId}`}>Verificar autenticidade deste documento</a></p> : null}
        </section>
      ) : (
        <section className="rounded-lg border border-border bg-card p-6 text-center" data-testid="assinar-message">
          <h1 className="text-xl font-semibold">{msg?.title ?? "Link inválido"}</h1>
          <p className="mt-2 text-sm text-muted">{msg?.text ?? MESSAGES.invalid!.text}</p>
          {view.title ? <p className="mt-2 text-xs text-muted">{view.title} — {view.office}</p> : null}
        </section>
      )}
    </main>
  );
}
