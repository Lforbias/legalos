import type { Metadata } from "next";
import Link from "next/link";
import { CircleCheck } from "lucide-react";
import { EmptyState } from "@/components/evolution/empty-state";
import { AccessDenied } from "@/components/layout/access-denied";
import { PageHeader } from "@/components/layout/page-header";
import { Badge } from "@/components/ui/badge";
import { Card } from "@/components/ui/card";
import { formatDateTime } from "@/lib/dates/format";
import { formatYmd, dateToYmd } from "@/lib/dates/ymd";
import { formatMoneyBR } from "@/lib/validation/money";
import { FinanceNav } from "@/modules/finance/finance-nav";
import { ResolveMoneyForm } from "@/modules/finance/title-account-ui";
import { can } from "@/server/context";
import { listUnappliedMoney } from "@/server/services/title-account.service";
import { requireTenant } from "@/server/session";

export const metadata: Metadata = { title: "A resolver" };

export default async function UnappliedMoneyPage() {
  const { ctx } = await requireTenant();
  if (!can(ctx, "finance:read")) return <AccessDenied />;
  const items = await listUnappliedMoney(ctx);
  const canWrite = can(ctx, "finance:write");
  return (
    <div className="mx-auto max-w-7xl">
      <PageHeader title="A resolver" description="Dinheiro recebido sem título para aplicar. O sistema não devolve nem transfere nada: resolva no banco ou no título e registre aqui." />
      <FinanceNav current="resolver" />
      {items.length === 0 ? (
        <Card><EmptyState icon={CircleCheck} title="Nada pendente" description="Aqui aparece o dinheiro recebido que ainda não tem título para aplicar." actionLabel="Ver lançamentos" actionHref="/financeiro/lancamentos" /></Card>
      ) : (
        <Card>
          <ul className="divide-y divide-border">
            {items.map((i) => (
              <li key={i.key} className="px-4 py-3 text-sm" data-testid="unapplied-money">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="min-w-0"><Badge>{i.source}</Badge> <span className="ml-1 font-medium">{i.reason}</span></div>
                  <span className="font-semibold tabular-nums">{formatMoneyBR(i.amount)}</span>
                </div>
                <p className="text-xs text-muted">
                  {i.source === "Extrato" ? formatYmd(dateToYmd(i.receivedAt)) : formatDateTime(i.receivedAt, ctx.timezone)}
                  {i.clientName ? ` · ${i.clientName}` : ""} · {i.href ? <Link className="text-primary-text hover:underline" href={i.href}>{i.description}</Link> : i.description}
                </p>
                {canWrite && i.source !== "Extrato" ? <ResolveMoneyForm itemKey={i.key} /> : null}
              </li>
            ))}
          </ul>
        </Card>
      )}
    </div>
  );
}
