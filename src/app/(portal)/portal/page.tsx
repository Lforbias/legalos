import type { Metadata } from "next";
import { Alert } from "@/components/ui/alert";
import { PortalHomeView } from "@/modules/portal/portal-views";
import { hasPortalAccess, listPortalCases, listPortalDocuments } from "@/server/services/portal.service";
import { listPortalSignatures } from "@/server/services/portal-signature.service";
import { listMyMessages, listMyPendings } from "@/server/services/portal-plus.service";
import { requireTenant } from "@/server/session";

export const metadata: Metadata = { title: "Portal do cliente" };

export default async function PortalHome() {
  const { ctx, organization } = await requireTenant();
  if (!(await hasPortalAccess(ctx))) {
    return <Alert tone="warning">Seu acesso ao portal não está ativo. Entre em contato com o escritório.</Alert>;
  }
  const [cases, documents, pendings, messages, signatures] = await Promise.all([listPortalCases(ctx), listPortalDocuments(ctx), listMyPendings(ctx), listMyMessages(ctx), listPortalSignatures(ctx)]);
  return <PortalHomeView cases={cases} documents={documents} pendings={pendings} messages={messages} signatures={signatures} tz={organization.timezone} />;
}
