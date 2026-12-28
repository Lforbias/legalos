import type { Metadata } from "next";
import Link from "next/link";
import { Alert } from "@/components/ui/alert";
import { buttonVariants } from "@/components/ui/button";
import { PortalHomeView } from "@/modules/portal/portal-views";
import { hasPortalAccess, listPortalCases, listPortalDocuments, officeWhatsapp } from "@/server/services/portal.service";
import { listPortalSignatures } from "@/server/services/portal-signature.service";
import { listMyMessages, listMyPendings } from "@/server/services/portal-plus.service";
import { requireTenant } from "@/server/session";

export const metadata: Metadata = { title: "Portal do cliente" };

export default async function PortalHome() {
  const { ctx, organization } = await requireTenant();
  const team = ctx.roleKey !== "CLIENT";
  if ((team && !ctx.permissions.has("portal:access")) || !(await hasPortalAccess(ctx))) {
    if (team) {
      return (
        <div className="space-y-3">
          <Alert tone="info">Esta é a área dos clientes do escritório. Sua conta é da equipe, então não há nada para ver aqui: seu acesso ao sistema continua normal.</Alert>
          <Link href="/dashboard" className={buttonVariants({})}>Voltar ao sistema</Link>
        </div>
      );
    }
    const phone = await officeWhatsapp(ctx);
    return (
      <div className="space-y-3">
        <Alert tone="warning">Seu acesso ao portal não está ativo. Entre em contato com o escritório {organization.name}.</Alert>
        {phone ? <a href={`https://wa.me/${phone.replace(/\D/g, "")}`} target="_blank" rel="noreferrer" className={buttonVariants({})}>Falar no WhatsApp: {phone}</a> : null}
      </div>
    );
  }
  const [cases, documents, pendings, messages, signatures] = await Promise.all([listPortalCases(ctx), listPortalDocuments(ctx), listMyPendings(ctx), listMyMessages(ctx), listPortalSignatures(ctx)]);
  return <PortalHomeView cases={cases} documents={documents} pendings={pendings} messages={messages} signatures={signatures} tz={organization.timezone} />;
}
