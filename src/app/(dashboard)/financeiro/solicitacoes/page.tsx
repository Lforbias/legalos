import type { Metadata } from "next";
import Link from "next/link";
import { Plus } from "lucide-react";
import { AccessDenied } from "@/components/layout/access-denied";
import { PageHeader } from "@/components/layout/page-header";
import { Badge } from "@/components/ui/badge";
import { buttonVariants as bv } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { formatDate } from "@/lib/dates/format";
import { formatYmd } from "@/lib/dates/ymd";
import { REQUEST_STATUS_LABEL, REQUEST_STATUS_TONE, type RequestStatus } from "@/lib/finance/request";
import { FinanceNav } from "@/modules/finance/finance-nav";
import { can } from "@/server/context";
import { canRequest, listFinanceRequests } from "@/server/services/finance-request.service";
import { requireTenant } from "@/server/session";

export const metadata: Metadata = { title: "Solicitações financeiras" };

export default async function RequestsPage({ searchParams }: { searchParams: Promise<{ ver?: string }> }) {
  const { ctx } = await requireTenant();
  const reads = can(ctx, "finance:read");
  if (!reads && !canRequest(ctx)) return <AccessDenied />;
  const closed = (await searchParams).ver === "encerradas";
  const rows = await listFinanceRequests(ctx, { closed });
  const tab = (active: boolean) => bv({ size: "sm", variant: active ? "primary" : "secondary" });
  return (
    <div className="mx-auto max-w-5xl">
      <PageHeader
        title="Solicitações financeiras"
        description={reads ? "O que foi combinado e ainda precisa virar lançamento." : "Seus pedidos ao Financeiro."}
        actions={canRequest(ctx) ? <Link href="/financeiro/solicitacoes/nova" className={bv({})}><Plus className="h-4 w-4" aria-hidden /> Nova solicitação</Link> : undefined}
      />
      {reads ? <FinanceNav current="solicitacoes" /> : null}
      <div className="mb-3 flex gap-2">
        <Link href="/financeiro/solicitacoes" className={tab(!closed)}>Abertas</Link>
        <Link href="/financeiro/solicitacoes?ver=encerradas" className={tab(closed)}>Encerradas</Link>
      </div>
      <Card>
        {rows.length === 0 ? <p className="p-6 text-center text-sm text-muted">{closed ? "Nenhuma solicitação encerrada." : "Nenhuma solicitação aberta."}</p> : (
          <ul className="divide-y divide-border">
            {rows.map((r) => (
              <li key={r.id} className="flex flex-wrap items-center justify-between gap-2 px-4 py-3 text-sm" data-testid="finance-request-row">
                <div className="min-w-0">
                  <Link href={`/financeiro/solicitacoes/${r.id}`} className="font-medium text-primary-text hover:underline">{r.title}</Link>
                  <p className="text-xs text-muted">{r.clientName} · pedido por {r.requestedBy} em {formatDate(r.createdAt, ctx.timezone)}{r.dueOn ? ` · lançar até ${formatYmd(r.dueOn)}` : ""}</p>
                </div>
                <div className="flex gap-1">
                  {r.urgent ? <Badge tone="danger">Urgente</Badge> : null}
                  {r.late ? <Badge tone="danger">Atrasada</Badge> : null}
                  <Badge tone={REQUEST_STATUS_TONE[r.status as RequestStatus]}>{REQUEST_STATUS_LABEL[r.status as RequestStatus]}</Badge>
                </div>
              </li>
            ))}
          </ul>
        )}
      </Card>
    </div>
  );
}
