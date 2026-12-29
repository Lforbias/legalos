import type { Metadata } from "next";
import { AccessDenied } from "@/components/layout/access-denied";
import { PageHeader } from "@/components/layout/page-header";
import { RecordBackLink } from "@/components/layout/record-back-link";
import { Card, CardBody } from "@/components/ui/card";
import { db } from "@/lib/db/client";
import { NewRequestForm } from "@/modules/finance/request-ui";
import { can } from "@/server/context";
import { caseVisibility } from "@/server/services/case.service";
import { canRequest } from "@/server/services/finance-request.service";
import { requireTenant } from "@/server/session";

export const metadata: Metadata = { title: "Nova solicitação financeira" };
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export default async function NewRequestPage({ searchParams }: { searchParams: Promise<{ processo?: string; cliente?: string; contrato?: string }> }) {
  const { ctx } = await requireTenant();
  if (!canRequest(ctx)) return <AccessDenied />;
  const sp = await searchParams;
  const pick = (v?: string) => (v && UUID.test(v) ? v : "");
  const org = ctx.organizationId;
  const contract = pick(sp.contrato) && can(ctx, "finance:read") ? await db.feeContract.findFirst({ where: { id: pick(sp.contrato), organizationId: org }, select: { id: true, clientId: true, caseId: true, title: true } }) : null;
  const caseId = contract?.caseId ?? pick(sp.processo);
  const [clients, cases, people] = await Promise.all([
    can(ctx, "finance:write") && can(ctx, "clients:read") ? db.client.findMany({ where: { organizationId: org, deletedAt: null }, select: { id: true, name: true }, orderBy: { name: "asc" }, take: 2000 }) : null,
    can(ctx, "cases:read") ? db.case.findMany({ where: { AND: [{ organizationId: org, deletedAt: null }, caseVisibility(ctx)] }, select: { id: true, title: true, number: true }, orderBy: { updatedAt: "desc" }, take: 500 }) : [],
    db.membership.findMany({ where: { organizationId: org, status: "ACTIVE", role: { key: { not: "CLIENT" } } }, select: { userId: true, user: { select: { name: true } } }, orderBy: { user: { name: "asc" } } }),
  ]);
  const chosen = caseId && !cases.some((c) => c.id === caseId)
    ? await db.case.findFirst({ where: { AND: [{ id: caseId, organizationId: org, deletedAt: null }, caseVisibility(ctx)] }, select: { id: true, title: true, number: true } })
    : null;
  const options = [...(chosen ? [chosen] : []), ...cases];
  return (
    <div className="mx-auto max-w-3xl">
      <RecordBackLink href="/financeiro/solicitacoes">Solicitações</RecordBackLink>
      <PageHeader title="Nova solicitação financeira" description="Conte o combinado. O Financeiro lança e avisa você." />
      <Card>
        <CardBody>
          <NewRequestForm
            initial={{ clientId: contract?.clientId ?? pick(sp.cliente), caseId: options.some((c) => c.id === caseId) ? caseId : "", feeContractId: contract?.id ?? "", title: contract?.title ?? "" }}
            clients={clients}
            cases={options.map((c) => ({ id: c.id, name: c.number ? `${c.title} (${c.number})` : c.title }))}
            people={people.map((p) => ({ id: p.userId, name: p.user.name }))}
          />
        </CardBody>
      </Card>
    </div>
  );
}
