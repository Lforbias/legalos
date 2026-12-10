import type { Metadata } from "next";
import { AccessDenied } from "@/components/layout/access-denied";
import { PageHeader } from "@/components/layout/page-header";
import { Card, CardBody, CardHeader } from "@/components/ui/card";
import { FeeConfigPanel } from "@/modules/finance/fee-ui";
import { ItauPixConfigPanel } from "@/modules/finance/pix-itau-ui";
import { can } from "@/server/context";
import { getFeeAsaasStatus } from "@/server/services/fee-charge.service";
import { getItauPixStatus } from "@/server/services/fee-pix-itau.service";
import { listAccounts } from "@/server/services/finance.service";
import { requireTenant } from "@/server/session";

export const metadata: Metadata = { title: "Cobrança por Pix e boleto" };

export default async function CobrancaPage() {
  const { ctx } = await requireTenant();
  if (!can(ctx, "finance:manage")) return <AccessDenied />;
  const [status, accounts, itau] = await Promise.all([getFeeAsaasStatus(ctx), listAccounts(ctx), getItauPixStatus(ctx)]);
  const acc = accounts.map((a) => ({ id: a.id, name: a.name }));
  const iso = (d: Date | null) => d?.toISOString() ?? null;
  return (
    <div className="mx-auto max-w-3xl">
      <PageHeader title="Cobrança por Pix e boleto" description="Gere Pix (Itaú ou Asaas) e boleto (Asaas) de honorários. Quando o cliente paga, o sistema dá a baixa sozinho no lançamento." />
      <Card>
        <CardHeader title="Pix Itaú (API Pix do banco)" description="Gere Pix de honorários direto na conta Itaú do escritório. O Itaú avisa na hora quando o cliente paga e o sistema dá a baixa." />
        <CardBody><ItauPixConfigPanel status={{ ...itau, certNotAfter: iso(itau.certNotAfter), webhookRegisteredAt: iso(itau.webhookRegisteredAt), webhookLastAt: iso(itau.webhookLastAt) }} accounts={acc} /></CardBody>
      </Card>
      <Card className="mt-4"><CardHeader title="Asaas" description="Pix e boleto pela conta Asaas do escritório." /><CardBody><FeeConfigPanel status={status} accounts={acc} /></CardBody></Card>
    </div>
  );
}
