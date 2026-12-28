import type { Metadata } from "next";
import { Brand } from "@/components/layout/brand";
import { VerifyCode } from "@/modules/signatures/verify-code";
import { VerifyFile } from "@/modules/signatures/verify-file";
import { getPublicVerification } from "@/server/services/signature-legalos.service";
import { getRequestMeta } from "@/server/session";

export const metadata: Metadata = { title: "Verificar assinatura", robots: { index: false, follow: false }, referrer: "no-referrer" };
export const dynamic = "force-dynamic";

const STATUS: Record<string, string> = { PENDING: "Aguardando assinaturas", SIGNED: "Assinado por todos", REFUSED: "Recusado", CANCELED: "Cancelado", EXPIRED: "Expirado" };
const utc = (d: Date) => `${d.toISOString().replace("T", " ").slice(0, 19)} UTC`;
/** Quem confere lê no horário de Brasília; o UTC fica em letra pequena. */
const when = (d: Date) => (
  <>
    {d.toLocaleDateString("pt-BR", { timeZone: "America/Sao_Paulo" })} às {d.toLocaleTimeString("pt-BR", { timeZone: "America/Sao_Paulo", hour: "2-digit", minute: "2-digit" })} (horário de Brasília)
    <span className="block text-xs text-muted">{utc(d)}</span>
  </>
);

export default async function VerifyPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const v = await getPublicVerification(id, await getRequestMeta());
  return (
    <main className="mx-auto flex min-h-screen max-w-3xl flex-col gap-4 px-4 py-8" data-testid="verificar-page">
      <div className="flex items-center justify-between"><Brand /><span className="text-xs text-muted">Verificação de assinatura eletrônica</span></div>
      {!v ? (
        <section className="rounded-lg border border-border bg-card p-6"><h1 className="text-xl font-semibold">Registro não encontrado</h1><p className="mt-2 text-sm text-muted">Não existe pedido de assinatura LegalOS com este identificador. Isso não quer dizer, por si só, que o documento seja falso. As causas mais comuns são:</p><ul className="mt-2 list-disc pl-5 text-sm text-muted"><li>o link foi copiado pela metade;</li><li>um caractere do código foi digitado errado;</li><li>o código é de outro sistema de assinatura.</li></ul><VerifyCode /><p className="mt-3 text-sm text-muted">Se continuar sem encontrar, fale com o escritório que enviou o documento.</p></section>
      ) : (
        <>
          <section className="rounded-lg border border-border bg-card p-5">
            <h1 className="text-xl font-semibold" data-testid="verify-title">{v.title}</h1>
            <p className="text-sm text-muted">{v.office}</p>
            <p className={`mt-3 text-lg font-semibold ${!v.chainOk ? "text-danger" : v.status === "SIGNED" ? "text-success" : "text-fg"}`} data-testid="verify-answer">
              {!v.chainOk ? "Atenção: o registro desta assinatura não confere." : v.status === "SIGNED" ? "Documento assinado e registro sem alterações." : `Este documento ainda não vale como assinado: ${STATUS[v.status]!.toLowerCase()}.`}
            </p>
            {v.chainOk && v.status === "SIGNED" ? <p className="mt-1 text-sm text-muted">Para conferir se o seu arquivo é o mesmo que foi assinado, envie-o no quadro abaixo.</p> : null}
            <dl className="mt-3 grid gap-2 text-sm sm:grid-cols-2">
              <div><dt className="text-xs text-muted">Situação</dt><dd className="font-medium" data-testid="verify-status">{STATUS[v.status]}</dd></div>
              <div><dt className="text-xs text-muted">Criado em</dt><dd>{when(v.createdAt)}</dd></div>
              {v.resolvedAt ? <div><dt className="text-xs text-muted">Encerrado em</dt><dd>{when(v.resolvedAt)}</dd></div> : null}
            </dl>
            <details className="mt-4 text-sm">
              <summary className="cursor-pointer text-xs font-medium text-muted">Detalhes técnicos</summary>
              <dl className="mt-2 grid gap-2 sm:grid-cols-2">
              <div className="sm:col-span-2"><dt className="text-xs text-muted">Pedido</dt><dd className="break-all font-mono text-xs">{v.id}</dd></div>
              <div className="sm:col-span-2"><dt className="text-xs text-muted">SHA-256 do PDF original</dt><dd className="break-all font-mono text-xs">{v.originalSha256 ?? "—"}</dd></div>
              <div className="sm:col-span-2"><dt className="text-xs text-muted">SHA-256 do PDF selado (final)</dt><dd className="break-all font-mono text-xs" data-testid="verify-final-hash">{v.finalSha256 ?? (v.status === "SIGNED" ? "Em processamento. Volte em instantes." : "—")}</dd></div>
              {v.icp ? <div className="sm:col-span-2" data-testid="verify-icp"><dt className="text-xs text-muted">Assinatura digital do escritório (ICP-Brasil)</dt><dd>{v.icp.subject}{v.icp.issuer ? <span className="text-muted"> · emissor {v.icp.issuer}</span> : null}<span className="text-muted"> · série {v.icp.serial}</span>{v.icp.timestampedAt ? <span> · carimbo do tempo {utc(v.icp.timestampedAt)}{v.icp.tsaHost ? ` (${v.icp.tsaHost})` : ""}</span> : <span className="text-muted"> · sem carimbo do tempo</span>}<br /><span className="text-xs text-muted">Confira também a assinatura digital no painel de assinaturas do seu leitor de PDF (por exemplo, Adobe) ou em validar.iti.gov.br.</span></dd></div> : null}
              <div className="sm:col-span-2"><dt className="text-xs text-muted">Trilha de eventos</dt><dd data-testid="verify-chain">{v.chainOk ? "Íntegra: a cadeia de hashes confere." : "ATENÇÃO: a cadeia de hashes não confere."}</dd></div>
              </dl>
            </details>
          </section>
          <section className="rounded-lg border border-border bg-card p-5">
            <h2 className="text-sm font-semibold">Signatários</h2>
            <ul className="mt-2 divide-y divide-border text-sm">
              {v.signers.map((s) => (
                <li key={s.position} className="py-2" data-testid="verify-signer"><span className="font-medium">{s.name}</span>{s.cpf ? <span className="text-muted"> · CPF {s.cpf}</span> : null} · {s.status === "SIGNED" ? `assinou em ${s.signedAt!.toLocaleDateString("pt-BR", { timeZone: "America/Sao_Paulo" })} às ${s.signedAt!.toLocaleTimeString("pt-BR", { timeZone: "America/Sao_Paulo", hour: "2-digit", minute: "2-digit" })} (Brasília)` :(({ PENDING: "aguardando", REFUSED: "recusou", EXPIRED: "expirou", CANCELED: "cancelado" }) as Record<string, string>)[s.status] ?? s.status}<br /><span className="text-xs text-muted">verificado por {s.contact}</span></li>
              ))}
            </ul>
          </section>
          <VerifyFile finalSha256={v.finalSha256} originalSha256={v.originalSha256} />
          <p className="text-xs text-muted">Esta é uma assinatura eletrônica (Lei 14.063/2020 e MP 2.200-2/2001, art. 10, § 2º), a assinatura dos signatários não usa certificado ICP-Brasil; quando este registro mostra a assinatura digital do escritório, ela vale apenas para o escritório. A data e hora vêm do servidor do LegalOS. Por privacidade, esta página não mostra IP, e-mail nem CPF completos.</p>
        </>
      )}
    </main>
  );
}
