import type { Metadata } from "next";
import Link from "next/link";
import { PageHeader } from "@/components/layout/page-header";
import { AccessDenied } from "@/components/layout/access-denied";
import { Card, CardBody, CardHeader } from "@/components/ui/card";
import { SignatureForm, SignatureList } from "@/modules/signatures/signature-ui";
import { toSignatureViews } from "@/modules/signatures/view";
import { can } from "@/server/context";
import { listSignatures, signatureCounts } from "@/server/services/signature.service";
import { requireTenant } from "@/server/session";

export const metadata: Metadata = { title: "Assinaturas" };
export const dynamic = "force-dynamic";

const FILTERS = [
  { key: "pending", label: "Aguardando", status: "PENDING" as const },
  { key: "overdue", label: "Atrasadas", status: "overdue" as const },
  { key: "signed", label: "Assinadas", status: "SIGNED" as const },
  { key: "refused", label: "Recusadas", status: "REFUSED" as const },
  { key: "canceled", label: "Canceladas", status: "CANCELED" as const },
];

export default async function SignaturesPage({ searchParams }: { searchParams: Promise<{ status?: string }> }) {
  const { ctx } = await requireTenant();
  if (!can(ctx, "documents:read")) return <AccessDenied />;
  const sp = await searchParams;
  const current = FILTERS.find((f) => f.key === sp.status) ?? FILTERS[0]!;
  const [rows, counts] = await Promise.all([listSignatures(ctx, { status: current.status }), signatureCounts(ctx)]);
  const canWrite = can(ctx, "documents:write");
  return (
    <div className="mx-auto max-w-4xl" data-testid="signatures-page">
      <PageHeader title="Assinaturas" description="Procurações, contratos e outros documentos enviados para assinar. Cada pedido mostra há quanto tempo está esperando; quando passa do prazo de cobrança, aparece na Central de alertas." />
      <div className="mb-4 grid gap-3 sm:grid-cols-3">
        <Card><CardBody><p className="text-xs text-muted">Aguardando assinatura</p><p className="text-2xl font-semibold" data-testid="sig-count-pending">{counts.pending}</p></CardBody></Card>
        <Card><CardBody><p className="text-xs text-muted">Atrasadas (cobrar)</p><p className="text-2xl font-semibold text-danger" data-testid="sig-count-overdue">{counts.overdue}</p></CardBody></Card>
        <Card><CardBody><p className="text-xs text-muted">Assinadas</p><p className="text-2xl font-semibold" data-testid="sig-count-signed">{counts.signed}</p></CardBody></Card>
      </div>
      <div className="mb-3 flex flex-wrap gap-1.5" role="group" aria-label="Filtrar por situação">
        {FILTERS.map((f) => (
          <Link key={f.key} href={f.key === "pending" ? "/assinaturas" : `/assinaturas?status=${f.key}`} aria-current={f.key === current.key ? "true" : undefined}
            className={`rounded-full border px-2.5 py-1 text-xs ${f.key === current.key ? "border-primary bg-info-bg text-primary-text" : "border-border text-muted hover:text-fg"}`}>
            {f.label}
          </Link>
        ))}
      </div>
      <Card>
        <CardBody>
          <SignatureList rows={toSignatureViews(rows, ctx.timezone)} canWrite={canWrite} empty="Nenhum pedido nesta situação." />
        </CardBody>
      </Card>
      {canWrite ? (
        <Card className="mt-4">
          <CardHeader title="Registrar envio para assinatura" description="Use depois de mandar o documento ao cliente. O prazo de cobrança começa agora." />
          <CardBody><SignatureForm /></CardBody>
        </Card>
      ) : null}
    </div>
  );
}
