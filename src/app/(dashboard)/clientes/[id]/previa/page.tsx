import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { AccessDenied } from "@/components/layout/access-denied";
import { NotFoundError } from "@/lib/permissions/check";
import { uuidSchema } from "@/lib/validation/common";
import { PortalHomeView } from "@/modules/portal/portal-views";
import { PortalPreviewFrame, PreviewWithheld } from "@/modules/portal/preview-frame";
import { canPreviewPortal, previewPortalHome } from "@/server/services/portal-preview.service";
import { requireTenant } from "@/server/session";

export const metadata: Metadata = { title: "Prévia do portal" };

export default async function PortalPreviewPage({ params }: { params: Promise<{ id: string }> }) {
  const { ctx, organization } = await requireTenant();
  if (!canPreviewPortal(ctx)) return <AccessDenied />;
  const id = uuidSchema.safeParse((await params).id);
  if (!id.success) notFound();
  const data = await previewPortalHome(ctx, id.data).catch((e) => (e instanceof NotFoundError ? null : Promise.reject(e)));
  if (!data) notFound();
  return (
    <PortalPreviewFrame organizationName={organization.name} client={data.client}>
      <div className="space-y-4">
        <PreviewWithheld count={data.withheld} />
        <PortalHomeView cases={data.cases} documents={data.documents} pendings={data.pendings} messages={data.messages} signatures={data.signatures} tz={organization.timezone} previewBase={`/clientes/${data.client.id}/previa`} />
      </div>
    </PortalPreviewFrame>
  );
}
