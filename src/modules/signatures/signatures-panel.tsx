import { Card, CardBody, CardHeader } from "@/components/ui/card";
import { db } from "@/lib/db/client";
import { can, type TenantContext } from "@/server/context";
import { assinaAiStatus } from "@/server/services/assinaai.service";
import { legalosCapabilities } from "@/server/services/signature-legalos.service";
import { listSignatures } from "@/server/services/signature.service";
import { AssinaAiSendForm } from "./assinaai-ui";
import { LegalosSendForm } from "./legalos-ui";
import { SignatureForm, SignatureList } from "./signature-ui";
import { toSignatureViews } from "./view";

/** Pedidos de assinatura de UM cliente ou processo, com o formulário de novo envio. */
export async function SignaturesPanel({ ctx, clientId, caseId, caseLabel }: { ctx: TenantContext; clientId?: string; caseId?: string; caseLabel?: string }) {
  if (!can(ctx, "documents:read")) return null;
  const rows = await listSignatures(ctx, { clientId, caseId, take: 100 });
  const client = clientId ? await db.client.findFirst({ where: { id: clientId, organizationId: ctx.organizationId, deletedAt: null }, select: { name: true } }) : null;
  const canWrite = can(ctx, "documents:write");
  const assina = await assinaAiStatus(ctx);
  const caps = await legalosCapabilities(ctx);
  return (
    <Card className="mt-4" data-testid="signatures-panel">
      <CardHeader title="Assinaturas" description="Procuração, contrato e outros documentos enviados para assinar. O sistema conta o tempo e avisa na Central de alertas quando passar do prazo de cobrança." />
      <CardBody>
        <SignatureList rows={toSignatureViews(rows, ctx.timezone)} canWrite={canWrite} empty="Nenhum documento enviado para assinatura." />
        {canWrite ? (
          <details className="mt-4 border-t border-border pt-4" data-testid="legalos-send">
            <summary className="cursor-pointer text-sm font-medium text-primary-text">Assinatura LegalOS: enviar PDF para assinar (link + código)</summary>
            <div className="mt-3"><LegalosSendForm clientId={clientId} caseId={caseId} caseLabel={caseLabel} clientLabel={client?.name} defaultSigner={client?.name} mailDelivers={caps.mailDelivers} whatsapp={caps.whatsapp} setup={caps.setup} canManageWhatsapp={can(ctx, "whatsapp:manage")} identityVault={caps.identityVault} ocr={caps.ocr} retentionDays={caps.retentionDays} /></div>
          </details>
        ) : null}
        {canWrite && assina.connected ? (
          <details className="mt-4 border-t border-border pt-4" data-testid="assinaai-send">
            <summary className="cursor-pointer text-sm font-medium text-primary-text">Enviar PDF para assinatura pelo Assina AI</summary>
            <div className="mt-3"><AssinaAiSendForm clientId={clientId} caseId={caseId} caseLabel={caseLabel} defaultSigner={client?.name} /></div>
          </details>
        ) : null}
        {canWrite ? (
          <details className="mt-4 border-t border-border pt-4">
            <summary className="cursor-pointer text-sm font-medium text-primary-text">Registrar envio para assinatura (feito por fora)</summary>
            <div className="mt-3"><SignatureForm clientId={clientId} caseId={caseId} caseLabel={caseLabel} defaultSigner={client?.name} /></div>
          </details>
        ) : null}
      </CardBody>
    </Card>
  );
}
