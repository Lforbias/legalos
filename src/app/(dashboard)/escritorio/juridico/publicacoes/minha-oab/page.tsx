import type { Metadata } from "next";
import { AccessDenied } from "@/components/layout/access-denied";
import { PageHeader } from "@/components/layout/page-header";
import { OabFinder } from "@/modules/djen/oab-finder";
import { UFS } from "@/lib/mni/tribunals";
import { can } from "@/server/context";
import { myOab } from "@/server/services/oab-preview.service";
import { requireTenant } from "@/server/session";

export const metadata: Metadata = { title: "Buscar pela OAB" };

export default async function MinhaOabPage() {
  const { ctx } = await requireTenant();
  if (!can(ctx, "cases:write")) return <AccessDenied />;
  const mine = await myOab(ctx);
  return (
    <div className="mx-auto max-w-4xl space-y-5">
      <PageHeader title="Processos com publicação recente" description="Digite a OAB e veja os processos que saíram no Diário (DJEN) nos últimos 30 dias. Não é a carteira completa: processos parados ou em segredo de justiça podem faltar." />
      <OabFinder ufs={[...UFS].sort()} initialNumber={mine?.oabNumber ?? ""} initialUf={mine?.oabUf ?? ""} />
    </div>
  );
}
