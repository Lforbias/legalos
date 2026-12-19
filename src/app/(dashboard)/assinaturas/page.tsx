import type { Metadata } from "next";
import Link from "next/link";
import { PageHeader } from "@/components/layout/page-header";
import { AccessDenied } from "@/components/layout/access-denied";
import { Card, CardBody, CardHeader } from "@/components/ui/card";
import { SignatureForm, SignatureList } from "@/modules/signatures/signature-ui";
import { AssinaAiConnect, AssinaAiSendForm } from "@/modules/signatures/assinaai-ui";
import { LEGALOS_NOTE, LegalosSendForm } from "@/modules/signatures/legalos-ui";
import { toAssinaAiStatusView, toSignatureViews } from "@/modules/signatures/view";
import { can } from "@/server/context";
import { assinaAiStatus } from "@/server/services/assinaai.service";
import { SealSettingsForm } from "@/modules/signatures/seal-settings-ui";
import { getSealSettings, legalosCapabilities } from "@/server/services/signature-legalos.service";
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
  const [rows, counts, assina, caps] = await Promise.all([listSignatures(ctx, { status: current.status }), signatureCounts(ctx), assinaAiStatus(ctx), legalosCapabilities(ctx)]);
  const canWrite = can(ctx, "documents:write");
  const canSeal = can(ctx, "certificates:manage") && can(ctx, "certificates:sign");
  const seal = canSeal ? await getSealSettings(ctx) : null;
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
        <Card className="mt-4" data-testid="legalos-card">
          <CardHeader title="Assinatura LegalOS" description={LEGALOS_NOTE} />
          <CardBody><LegalosSendForm mailDelivers={caps.mailDelivers} whatsapp={caps.whatsapp} setup={caps.setup} canManageWhatsapp={can(ctx, "whatsapp:manage")} identityVault={caps.identityVault} ocr={caps.ocr} retentionDays={caps.retentionDays} /></CardBody>
        </Card>
      ) : null}
      {seal ? (
        <Card className="mt-4" data-testid="seal-card">
          <CardHeader title="Selo ICP-Brasil e carimbo do tempo" description="Opcional. O PDF final da Assinatura LegalOS recebe a assinatura digital do escritório com o certificado A1 escolhido e, se configurado, o carimbo do tempo. A assinatura dos signatários continua sendo eletrônica simples." />
          <CardBody><SealSettingsForm certificateId={seal.certificateId} tsaEnabled={seal.tsaEnabled} tsaUrl={seal.tsaUrl} vault={seal.vault} certificates={seal.certificates.map((c) => ({ id: c.id, label: c.label, subjectCn: c.subjectCn, validUntil: c.notAfter.toISOString().slice(0, 10).split("-").reverse().join("/") }))} /></CardBody>
        </Card>
      ) : null}
      {canWrite && assina.connected ? (
        <Card className="mt-4">
          <CardHeader title="Enviar PDF pelo Assina AI" description="O signatário recebe o link por e-mail ou WhatsApp; quando assinar, o LegalOS atualiza sozinho." />
          <CardBody><AssinaAiSendForm /></CardBody>
        </Card>
      ) : null}
      {canWrite ? (
        <Card className="mt-4">
          <CardHeader title="Registrar envio para assinatura (feito por fora)" description="Use depois de mandar o documento ao cliente. O prazo de cobrança começa agora." />
          <CardBody><SignatureForm /></CardBody>
        </Card>
      ) : null}
      <Card className="mt-4">
        <CardHeader title="Assina AI" description="Conecte a conta do escritório para enviar e acompanhar as assinaturas sem sair do LegalOS." />
        <CardBody><AssinaAiConnect status={toAssinaAiStatusView(assina, ctx.timezone)} canManage={can(ctx, "integrations:manage")} /></CardBody>
      </Card>
    </div>
  );
}
