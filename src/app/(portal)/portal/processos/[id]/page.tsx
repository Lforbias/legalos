import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { ForbiddenError, NotFoundError } from "@/lib/permissions/check";
import { uuidSchema } from "@/lib/validation/common";
import { PortalCaseView } from "@/modules/portal/portal-views";
import { getPortalCase } from "@/server/services/portal.service";
import { approvedUpdatesForPortalCase } from "@/server/services/portal-plus.service";
import { requireTenant } from "@/server/session";

export const metadata: Metadata = { title: "Processo" };

export default async function PortalCasePage({ params }: { params: Promise<{ id: string }> }) {
  const { ctx } = await requireTenant();
  const id = uuidSchema.safeParse((await params).id);
  if (!id.success) notFound();
  const data = await getPortalCase(ctx, id.data).catch((e) => (e instanceof NotFoundError || e instanceof ForbiddenError ? null : Promise.reject(e)));
  if (!data) notFound();
  const updates = await approvedUpdatesForPortalCase(ctx, data.case.id);
  return <PortalCaseView case={data.case} documents={data.documents} updates={updates} />;
}
