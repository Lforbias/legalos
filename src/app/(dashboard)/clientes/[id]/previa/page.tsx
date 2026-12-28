import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { buttonVariants } from "@/components/ui/button";
import { can } from "@/server/context";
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
        {/* aviso só para a equipe: a prévia não existe no portal do cliente */}
        {data.cases.length === 0 && data.documents.length === 0 && data.withheld === 0 ? (
          <div className="rounded-md border border-dashed border-border bg-surface-2 p-4 text-sm" data-testid="preview-nothing-shared">
            <p className="font-medium">Seu cliente ainda não vê nada.</p>
            <p className="mt-1 text-muted">Abra um processo ou um documento deste cliente e compartilhe com o portal. Este aviso aparece só para a equipe.</p>
            <Link href={`/clientes/${data.client.id}?aba=${can(ctx, "cases:read") ? "processos" : "documentos"}`} className={`${buttonVariants({ size: "sm" })} mt-3`}>Escolher o que compartilhar</Link>
          </div>
        ) : null}
        <PortalHomeView cases={data.cases} documents={data.documents} pendings={data.pendings} messages={data.messages} signatures={data.signatures} tz={organization.timezone} previewBase={`/clientes/${data.client.id}/previa`} />
      </div>
    </PortalPreviewFrame>
  );
}
