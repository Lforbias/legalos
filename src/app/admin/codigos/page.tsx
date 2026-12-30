import type { Metadata } from "next";
import { PageHeader } from "@/components/layout/page-header";
import { AdminSection, Kpi } from "@/modules/platform/admin-ui";
import { GiftCodeAdmin } from "@/modules/welcome/gift-code-admin";
import { requirePlatform } from "@/server/platform";
import { listGiftCodes } from "@/server/services/gift-code.service";

export const metadata: Metadata = { title: "Administração — códigos-presente" };
export const dynamic = "force-dynamic";

export default async function GiftCodesPage() {
  const { pc } = await requirePlatform();
  const codes = await listGiftCodes(pc);
  return (
    <div className="space-y-4">
      <PageHeader title="Códigos-presente" description="Crie benefícios de acesso com campanha, validade, limite de usos e trilha de auditoria." />
      <AdminSection title="Resumo">
        <div className="grid grid-cols-2 gap-3 md:grid-cols-3">
          <Kpi label="Códigos emitidos" value={codes.length} hint="Até os 100 mais recentes" />
          <Kpi label="Não revogados" value={codes.filter((c) => c.active).length} />
          <Kpi label="Resgates e reservas" value={codes.reduce((sum, c) => sum + c.redemptions, 0)} />
        </div>
      </AdminSection>
      <GiftCodeAdmin initialCodes={codes} />
    </div>
  );
}
