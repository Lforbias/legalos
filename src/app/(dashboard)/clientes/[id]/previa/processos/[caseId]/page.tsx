import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { AccessDenied } from "@/components/layout/access-denied";
import { NotFoundError } from "@/lib/permissions/check";
import { uuidSchema } from "@/lib/validation/common";
import { PortalCaseView } from "@/modules/portal/portal-views";
import { PortalPreviewFrame } from "@/modules/portal/preview-frame";
import { canPreviewPortal, previewPortalCase } from "@/server/services/portal-preview.service";
import { requireTenant } from "@/server/session";

export const metadata: Metadata = { title: "Prévia do portal" };

export default async function PortalPreviewCasePage({ params }: { params: Promise<{ id: string; caseId: string }> }) {
  const { ctx, organization } = await requireTenant();
  if (!canPreviewPortal(ctx)) return <AccessDenied />;
  const p = await params;
  const id = uuidSchema.safeParse(p.id);
  const caseId = uuidSchema.safeParse(p.caseId);
  if (!id.success || !caseId.success) notFound();
  const data = await previewPortalCase(ctx, id.data, caseId.data).catch((e) => (e instanceof NotFoundError ? null : Promise.reject(e)));
  if (!data) notFound();
  return (
    <PortalPreviewFrame organizationName={organization.name} client={data.client}>
      <PortalCaseView case={data.case} documents={data.documents} updates={data.updates} previewBase={`/clientes/${data.client.id}/previa`} />
    </PortalPreviewFrame>
  );
}
