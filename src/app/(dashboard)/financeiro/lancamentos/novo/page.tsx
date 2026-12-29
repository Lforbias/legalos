import type { Metadata } from "next";
import { AccessDenied } from "@/components/layout/access-denied";
import { PageHeader } from "@/components/layout/page-header";
import { db } from "@/lib/db/client";
import { todayYmd } from "@/lib/dates/ymd";
import { parseMoneyBR } from "@/lib/validation/money";
import { EntryForm } from "@/modules/finance/entry-form";
import { EMPTY_ENTRY } from "@/modules/finance/schemas";
import { can } from "@/server/context";
import { caseVisibility } from "@/server/services/case.service";
import { listAccounts, listCategories, listCostCenters } from "@/server/services/finance.service";
import { listCollaborators } from "@/server/services/collaborator.service";
import { requireTenant } from "@/server/session";

export const metadata: Metadata = { title: "Novo lançamento" };
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export default async function NewEntryPage({ searchParams }: { searchParams: Promise<{ cliente?: string; processo?: string; tipo?: string; valor?: string; descricao?: string }> }) {
  const { ctx } = await requireTenant();
  if (!can(ctx, "finance:write")) return <AccessDenied />;
  const sp = await searchParams;
  const [accounts, categories, costCenters] = await Promise.all([listAccounts(ctx), listCategories(ctx), listCostCenters(ctx)]);
  const canCases = can(ctx, "cases:read");
  const collaborators = await listCollaborators(ctx);
  const preCase = canCases && sp.processo && UUID.test(sp.processo)
    ? await db.case.findFirst({ where: { AND: [{ id: sp.processo, organizationId: ctx.organizationId, deletedAt: null }, caseVisibility(ctx)] }, select: { id: true, title: true, number: true } })
    : null;
  const client = sp.cliente && UUID.test(sp.cliente) && can(ctx, "clients:read") ? await db.client.findFirst({ where: { id: sp.cliente, organizationId: ctx.organizationId, deletedAt: null }, select: { id: true, name: true } }) : null;
  const caseId = preCase?.id ?? "";
  const today = todayYmd(ctx.timezone);
  const payable = sp.tipo === "pagar";
  return (
    <div className="mx-auto max-w-3xl">
      <PageHeader title="Novo lançamento" />
      <EntryForm
        initial={{ ...EMPTY_ENTRY, kind: payable ? "PAYABLE" : "RECEIVABLE", type: payable ? "EXPENSE" : "FEE", issueDate: today, dueDate: today, clientId: client?.id ?? "", caseId, amount: sp.valor && parseMoneyBR(sp.valor) !== null ? sp.valor.slice(0, 20) : "", description: (sp.descricao ?? "").slice(0, 200) }}
        accounts={accounts}
        categories={categories}
        costCenters={costCenters}
        collaborators={collaborators}
        caseLabel={canCases ? (preCase ? (preCase.number ? `${preCase.title} (${preCase.number})` : preCase.title) : "") : null}
        clientLabel={client?.name ?? ""}
      />
    </div>
  );
}
