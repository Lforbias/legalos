import type { Metadata } from "next";
import { Brand } from "@/components/layout/brand";
import { VerifyFile } from "@/modules/signatures/verify-file";
import { getPublicVerification } from "@/server/services/signature-legalos.service";
import { getRequestMeta } from "@/server/session";

export const metadata: Metadata = { title: "Verificar assinatura", robots: { index: false, follow: false }, referrer: "no-referrer" };
export const dynamic = "force-dynamic";

const STATUS: Record<string, string> = { PENDING: "Aguardando assinaturas", SIGNED: "Assinado por todos", REFUSED: "Recusado", CANCELED: "Cancelado", EXPIRED: "Expirado" };
const utc = (d: Date) => `${d.toISOString().replace("T", " ").slice(0, 19)} UTC`;

export default async function VerifyPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const v = await getPublicVerification(id, await getRequestMeta());
  return (
    <main className="mx-auto flex min-h-screen max-w-3xl flex-col gap-4 px-4 py-8" data-testid="verificar-page">
      <div className="flex items-center justify-between"><Brand /><span className="text-xs text-muted">Verificação de assinatura eletrônica</span></div>
      {!v ? (
        <section className="rounded-lg border border-border bg-card p-6 text-center"><h1 className="text-xl font-semibold">Registro não encontrado</h1><p className="mt-2 text-sm text-muted">Não existe pedido de assinatura LegalOS com este identificador.</p></section>
      ) : (
        <>
          <section className="rounded-lg border border-border bg-card p-5">
            <h1 className="text-xl font-semibold" data-testid="verify-title">{v.title}</h1>
            <p className="text-sm text-muted">{v.office}</p>
            <dl className="mt-3 grid gap-2 text-sm sm:grid-cols-2">
              <div><dt className="text-xs text-muted">Situação</dt><dd className="font-medium" data-testid="verify-status">{STATUS[v.status]}</dd></div>
              <div><dt className="text-xs text-muted">Pedido</dt><dd className="break-all font-mono text-xs">{v.id}</dd></div>
              <div><dt className="text-xs text-muted">Criado em</dt><dd>{utc(v.createdAt)}</dd></div>
              {v.resolvedAt ? <div><dt className="text-xs text-muted">Encerrado em</dt><dd>{utc(v.resolvedAt)}</dd></div> : null}
              <div className="sm:col-span-2"><dt className="text-xs text-muted">SHA-256 do PDF original</dt><dd className="break-all font-mono text-xs">{v.originalSha256 ?? "—"}</dd></div>
              <div className="sm:col-span-2"><dt className="text-xs text-muted">SHA-256 do PDF selado (final)</dt><dd className="break-all font-mono text-xs" data-testid="verify-final-hash">{v.finalSha256 ?? (v.status === "SIGNED" ? "Em processamento. Volte em instantes." : "—")}</dd></div>
              <div className="sm:col-span-2"><dt className="text-xs text-muted">Trilha de eventos</dt><dd data-testid="verify-chain">{v.chainOk ? "Íntegra: a cadeia de hashes confere." : "ATENÇÃO: a cadeia de hashes não confere."}</dd></div>
            </dl>
          </section>
          <section className="rounded-lg border border-border bg-card p-5">
            <h2 className="text-sm font-semibold">Signatários</h2>
            <ul className="mt-2 divide-y divide-border text-sm">
              {v.signers.map((s) => (
                <li key={s.position} className="py-2" data-testid="verify-signer"><span className="font-medium">{s.name}</span>{s.cpf ? <span className="text-muted"> · CPF {s.cpf}</span> : null} · {s.status === "SIGNED" ? `assinou em ${utc(s.signedAt!)}` : (({ PENDING: "aguardando", REFUSED: "recusou", EXPIRED: "expirou", CANCELED: "cancelado" }) as Record<string, string>)[s.status] ?? s.status}<br /><span className="text-xs text-muted">verificado por {s.contact}</span></li>
              ))}
            </ul>
          </section>
          <VerifyFile finalSha256={v.finalSha256} originalSha256={v.originalSha256} />
          <p className="text-xs text-muted">Esta é uma assinatura eletrônica (Lei 14.063/2020 e MP 2.200-2/2001, art. 10, § 2º), sem certificado ICP-Brasil. A data e hora vêm do servidor do LegalOS. Por privacidade, esta página não mostra IP, e-mail nem CPF completos.</p>
        </>
      )}
    </main>
  );
}
