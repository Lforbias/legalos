import type { Metadata } from "next";
import { AccessDenied } from "@/components/layout/access-denied";
import { PageHeader } from "@/components/layout/page-header";
import { Card, CardBody, CardHeader } from "@/components/ui/card";
import { FeeConfigPanel } from "@/modules/finance/fee-ui";
import { BolecodeConfigPanel, ItauPixConfigPanel } from "@/modules/finance/pix-itau-ui";
import { getBolecodeStatus } from "@/server/services/fee-bolecode-itau.service";
import { ItauStatementConfigPanel } from "@/modules/finance/itau-statement-ui";
import { getItauStatementStatus } from "@/server/services/itau-statement.service";
import { reconciliationEnabled } from "@/lib/finance/flags";
import { can } from "@/server/context";
import { getFeeAsaasStatus } from "@/server/services/fee-charge.service";
import { getItauPixStatus } from "@/server/services/fee-pix-itau.service";
import { listAccounts } from "@/server/services/finance.service";
import { requireTenant } from "@/server/session";

export const metadata: Metadata = { title: "Cobrança por Pix e boleto" };

export default async function CobrancaPage() {
  const { ctx } = await requireTenant();
  if (!can(ctx, "finance:manage")) return <AccessDenied />;
  const [status, accounts, itau, boleto, extrato] = await Promise.all([getFeeAsaasStatus(ctx), listAccounts(ctx), getItauPixStatus(ctx), getBolecodeStatus(ctx), getItauStatementStatus(ctx)]);
  const acc = accounts.map((a) => ({ id: a.id, name: a.name }));
  const iso = (d: Date | null) => d?.toISOString() ?? null;
  return (
    <div className="mx-auto max-w-3xl">
      <PageHeader title="Cobrança por Pix e boleto" description="Gere Pix e boleto (Itaú ou Asaas) de honorários. Quando o cliente paga, o sistema dá a baixa sozinho no lançamento." />
      <Card>
        <CardHeader title="Pix Itaú (API Pix do banco)" description="Gere Pix de honorários direto na conta Itaú do escritório. O Itaú avisa na hora quando o cliente paga e o sistema dá a baixa." />
        <CardBody><ItauPixConfigPanel status={{ ...itau, certNotAfter: iso(itau.certNotAfter), webhookRegisteredAt: iso(itau.webhookRegisteredAt), webhookLastAt: iso(itau.webhookLastAt) }} accounts={acc} /></CardBody>
      </Card>
      <Card className="mt-4" id="boleto-itau">
        <CardHeader title="Boleto Itaú com Pix (bolecode)" description="Boleto registrado na conta Itaú do escritório, com QR Code Pix. O cliente paga como preferir e a baixa é automática." />
        <CardBody><BolecodeConfigPanel status={{ ...boleto, testedAt: iso(boleto.testedAt) }} /></CardBody>
      </Card>
      <Card className="mt-4" id="extrato-itau">
        <CardHeader title="Extrato Itaú (conciliação bancária)" description="Traz o extrato da conta corrente Itaú para a conciliação, sem precisar baixar arquivo." />
        <CardBody><ItauStatementConfigPanel status={{ ...extrato, certNotAfter: iso(extrato.certNotAfter), lastImportAt: iso(extrato.lastImportAt) }} accounts={acc} reconciliationOn={reconciliationEnabled()} /></CardBody>
      </Card>
      <Card className="mt-4"><CardHeader title="Asaas" description="Pix e boleto pela conta Asaas do escritório." /><CardBody><FeeConfigPanel status={status} accounts={acc} /></CardBody></Card>
    </div>
  );
}
