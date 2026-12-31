import { GiftPolicyForm } from "@/modules/platform/wave10-controls";
import { giftPolicy, suspiciousCodes } from "@/server/services/platform-wave10.service";
import type { Metadata } from "next";
import { PageHeader } from "@/components/layout/page-header";
import { Card } from "@/components/ui/card";
import { campaignResults } from "@/server/services/platform-wave5.service";
import { AdminSection, Kpi } from "@/modules/platform/admin-ui";
import { GiftCodeAdmin } from "@/modules/welcome/gift-code-admin";
import { requirePlatform } from "@/server/platform";
import { listGiftCodes } from "@/server/services/gift-code.service";

export const metadata: Metadata = { title: "Administração — códigos-presente" };
export const dynamic = "force-dynamic";

export default async function GiftCodesPage() {
  const { pc } = await requirePlatform();
  const policy = await giftPolicy();
  const suspects = await suspiciousCodes(pc);
  const codes = await listGiftCodes(pc);
  const campaigns = await campaignResults(pc);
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
      <AdminSection title="Resultado por campanha">
        <Card className="overflow-x-auto p-4 text-sm">
          {campaigns.length === 0 ? <p className="text-muted">Nenhuma campanha ainda.</p> : (
            <table className="w-full text-left">
              <thead className="text-xs text-muted"><tr><th className="py-1">Campanha</th><th>Códigos</th><th>Resgates</th><th>Chegaram a pagar</th></tr></thead>
              <tbody>{campaigns.map((c) => <tr key={c.label} className="border-t border-border tabular-nums"><td className="py-1">{c.label}</td><td>{c.codes}</td><td>{c.used}</td><td>{c.paying}</td></tr>)}</tbody>
            </table>
          )}
        </Card>
      </AdminSection>
      <AdminSection title="Regra para novos códigos">
        <Card className="p-4"><GiftPolicyForm maxUses={policy.maxUses} requireEnd={policy.requireEnd} /></Card>
      </AdminSection>
      <AdminSection title="Resgates para revisar">
        <Card className="p-4 text-sm">
          {suspects.length === 0 ? <p className="text-muted">Nada suspeito nos resgates aplicados.</p> : (
            <ul className="divide-y divide-border">{suspects.map((s) => <li key={s.campaign + s.reason} className="py-1"><span>{s.campaign}: {s.reason}</span><span className="block break-all text-muted">{s.emails.join(", ")}</span></li>)}</ul>
          )}
          <p className="mt-2 text-xs text-muted">É só um aviso para você olhar. Nada é bloqueado.</p>
        </Card>
      </AdminSection>
      <GiftCodeAdmin initialCodes={codes} />
    </div>
  );
}
