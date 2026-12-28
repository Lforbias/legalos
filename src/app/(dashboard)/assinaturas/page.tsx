import type { Metadata } from "next";
import Link from "next/link";
import { PageHeader } from "@/components/layout/page-header";
import { buttonVariants as bv } from "@/components/ui/button";
import { AccessDenied } from "@/components/layout/access-denied";
import { Card, CardBody, CardHeader } from "@/components/ui/card";
import { SignatureForm, SignatureList } from "@/modules/signatures/signature-ui";
import { AssinaAiConnect, AssinaAiSendForm } from "@/modules/signatures/assinaai-ui";
import { LEGALOS_NOTE, LegalosSendForm } from "@/modules/signatures/legalos-ui";
import { toAssinaAiStatusView, toSignatureViews } from "@/modules/signatures/view";
import { can } from "@/server/context";
import { assinaAiStatus } from "@/server/services/assinaai.service";
import { SealSettingsForm } from "@/modules/signatures/seal-settings-ui";
import { canAdminSeal, getSealSettings, legalosCapabilities } from "@/server/services/signature-legalos.service";
import { listSignatures, signatureCounts } from "@/server/services/signature.service";
import { signaturePrefill } from "@/modules/signatures/prefill";
import { requireTenant } from "@/server/session";
import { DocumentTabs } from "@/modules/documents/section-tabs";

export const metadata: Metadata = { title: "Assinaturas" };
export const dynamic = "force-dynamic";

const FILTERS = [
  { key: "pending", label: "Aguardando", status: "PENDING" as const },
  { key: "overdue", label: "Atrasadas", status: "overdue" as const },
  { key: "signed", label: "Assinadas", status: "SIGNED" as const },
  { key: "refused", label: "Recusadas", status: "REFUSED" as const },
  { key: "canceled", label: "Canceladas", status: "CANCELED" as const },
];

export default async function SignaturesPage({ searchParams }: { searchParams: Promise<{ status?: string; documento?: string; cliente?: string }> }) {
  const { ctx } = await requireTenant();
  if (!can(ctx, "documents:read")) return <AccessDenied />;
  const sp = await searchParams;
  const current = FILTERS.find((f) => f.key === sp.status) ?? FILTERS[0]!;
  const [rows, counts, assina, caps] = await Promise.all([listSignatures(ctx, { status: current.status }), signatureCounts(ctx), assinaAiStatus(ctx), legalosCapabilities(ctx)]);
  const canWrite = can(ctx, "documents:write");
  // Vindo da ficha do cliente ou de um documento: o formulário abre no alto, já preenchido.
  const prefill = canWrite ? await signaturePrefill(ctx, sp) : null;
  const canSeal = canAdminSeal(ctx);
  const seal = canSeal ? await getSealSettings(ctx) : null;
  const legalosCard = canWrite ? (
    <Card id="enviar-para-assinar" className={`scroll-mt-20 ${prefill ? "mb-4" : "mt-4"}`} data-testid="legalos-card">
      <CardHeader title="Assinatura LegalOS" description={LEGALOS_NOTE} />
      <CardBody><LegalosSendForm key={`${prefill?.document?.id ?? ""}:${prefill?.clientId ?? ""}`} {...prefill} defaultDocument={prefill?.document} mailDelivers={caps.mailDelivers} whatsapp={caps.whatsapp} setup={caps.setup} canManageWhatsapp={can(ctx, "whatsapp:manage")} identityVault={caps.identityVault} ocr={caps.ocr} retentionDays={caps.retentionDays} /></CardBody>
    </Card>
  ) : null;
  return (
    <div className="mx-auto max-w-7xl" data-testid="signatures-page">
      <DocumentTabs current="/assinaturas" />
      <PageHeader title="Assinaturas" description="Procurações, contratos e outros documentos enviados para assinar. Cada pedido mostra há quanto tempo está esperando; quando passa do prazo de cobrança, aparece na Central de alertas." actions={canWrite ? <a href="#enviar-para-assinar" className={bv({})}>Enviar documento para assinar</a> : undefined} />
      {canWrite ? (
        <ol className="mb-4 grid gap-2 text-sm sm:grid-cols-3" data-testid="passos-assinatura">
          {["Escolha o cliente e o PDF", "Informe quem vai assinar", "Envie o link e acompanhe aqui"].map((t, i) => (
            <li key={t} className="flex items-center gap-2 rounded-lg border border-border p-3"><span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-info-bg text-xs font-semibold text-primary-text">{i + 1}</span>{t}</li>
          ))}
        </ol>
      ) : null}
      {prefill ? legalosCard : null}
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
      {prefill ? null : legalosCard}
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
