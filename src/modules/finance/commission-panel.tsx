import Link from "next/link";
import { Card, CardBody, CardHeader } from "@/components/ui/card";
import { formatYmd } from "@/lib/dates/ymd";
import { formatMoneyBR } from "@/lib/validation/money";
import { can, type TenantContext } from "@/server/context";
import { getEntryCommission } from "@/server/services/commission.service";
import { ENTRY_STATUS_LABEL } from "./schemas";
import { EntryCommissionForm } from "./commission-ui";

export async function CommissionPanel({ ctx, entryId }: { ctx: TenantContext; entryId: string }) {
  const data = await getEntryCommission(ctx, entryId);
  return (
    <Card className="mt-4">
      <CardHeader title="Comissão" description={data.enabled ? "Quem ganha comissão quando este honorário for recebido." : "A comissão automática está desligada. Ligue em Cadastros financeiros."} />
      <CardBody>
        <EntryCommissionForm entryId={entryId} people={data.people} initial={data.shares} installments={data.installments} canManage={can(ctx, "finance:manage")} />
        {data.generated.length ? (
          <ul className="mt-4 divide-y divide-border border-t border-border text-sm">
            {data.generated.map((g) => (
              <li key={g.id} className="flex flex-wrap justify-between gap-2 py-2">
                <Link href={`/financeiro/lancamentos/${g.id}`} className="text-primary-text hover:underline">{g.name} · vence {formatYmd(g.dueDate)}</Link>
                <span className="tabular-nums">{formatMoneyBR(g.amount)} · {ENTRY_STATUS_LABEL[g.status]}</span>
              </li>
            ))}
          </ul>
        ) : null}
      </CardBody>
    </Card>
  );
}
