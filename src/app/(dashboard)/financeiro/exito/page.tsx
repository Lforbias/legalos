import type { Metadata } from "next";
import { AccessDenied } from "@/components/layout/access-denied";
import { RecordBackLink } from "@/components/layout/record-back-link";
import { FinanceNav } from "@/modules/finance/finance-nav";
import { PageHeader } from "@/components/layout/page-header";
import { Card, CardBody } from "@/components/ui/card";
import { formatMoneyBR } from "@/lib/validation/money";
import { ContractsPanel } from "@/modules/finance/fee-ui";
import { can } from "@/server/context";
import { listFeeContracts } from "@/server/services/fee-charge.service";
import { feeForecast } from "@/server/services/fee-forecast.service";
import { FeeForecastPanel } from "@/modules/finance/fee-forecast-panel";
import { requireTenant } from "@/server/session";

export const metadata: Metadata = { title: "Contratos de êxito" };

export default async function ExitoPage() {
  const { ctx } = await requireTenant();
  if (!can(ctx, "finance:read")) return <AccessDenied />;
  const [data, forecast] = await Promise.all([listFeeContracts(ctx), feeForecast(ctx)]);
  return (
    <div className="mx-auto max-w-7xl">
      <RecordBackLink href="/financeiro">Financeiro</RecordBackLink>
      <PageHeader title="Contratos de êxito" description={`Honorários que só entram quando o processo render. Previsão dos contratos ativos com base estimada: ${formatMoneyBR(data.expectedTotal)}.`} />
      <FinanceNav current="exito" />
      <FeeForecastPanel data={forecast} timezone={ctx.timezone} />
      <Card><CardBody>
        <ContractsPanel canWrite={can(ctx, "finance:write")} canPickCase={can(ctx, "cases:read")} rows={data.items.map((r) => ({ id: r.id, title: r.title, clientName: r.clientName, percent: r.percent?.toString() ?? null, fixedAmount: r.fixedAmount?.toString() ?? null, baseNote: r.baseNote, status: r.status, expected: r.expected, entryId: r.entryId, caseId: r.caseId }))} />
      </CardBody></Card>
    </div>
  );
}
