import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { AccessDenied } from "@/components/layout/access-denied";
import { PageHeader } from "@/components/layout/page-header";
import { Badge } from "@/components/ui/badge";
import { buttonVariants as bv } from "@/components/ui/button";
import { Card, CardBody } from "@/components/ui/card";
import { db } from "@/lib/db/client";
import { dateToYmd } from "@/lib/dates/ymd";
import { uuidSchema } from "@/lib/validation/common";
import { CopyProposalButton } from "@/modules/crm/copy-button";
import { ProposalForm } from "@/modules/crm/proposal-form";
import { proposalText } from "@/modules/crm/proposal-text";
import { EMPTY_PROPOSAL, PROPOSAL_STATUS_LABEL, type ProposalStatusKey } from "@/modules/crm/schemas";
import { can } from "@/server/context";
import { getLead } from "@/server/services/crm.service";
import { NotFoundError } from "@/lib/permissions/check";
import { requireTenant } from "@/server/session";

export const metadata: Metadata = { title: "Proposta" };

/** `pid` = "nova" cria; um UUID edita o rascunho. Enviada, decidida ou com `?ver=1`: somente leitura. */
export default async function ProposalPage({ params, searchParams }: { params: Promise<{ id: string; pid: string }>; searchParams: Promise<{ ver?: string }> }) {
  const { ctx } = await requireTenant();
  if (!can(ctx, "crm:read")) return <AccessDenied />;
  const p = await params;
  const leadId = uuidSchema.safeParse(p.id);
  if (!leadId.success) notFound();
  const data = await getLead(ctx, leadId.data).catch((e) => (e instanceof NotFoundError ? null : Promise.reject(e)));
  if (!data) notFound();
  if (p.pid === "nova") {
    if (!can(ctx, "crm:write")) return <AccessDenied />;
    return (
      <div className="mx-auto max-w-3xl">
        <PageHeader title="Nova proposta" description={data.lead.name} />
        <ProposalForm leadId={leadId.data} initial={EMPTY_PROPOSAL} />
      </div>
    );
  }
  const pid = uuidSchema.safeParse(p.pid);
  if (!pid.success) notFound();
  const prop = await db.proposal.findFirst({ where: { id: pid.data, leadId: leadId.data, organizationId: ctx.organizationId, deletedAt: null } });
  if (!prop) notFound();
  if (prop.status !== "DRAFT" || (await searchParams).ver || !can(ctx, "crm:write")) {
    const text = proposalText(prop, data.lead.name);
    return (
      <div className="mx-auto max-w-3xl">
        <PageHeader
          title={prop.title}
          description={data.lead.name}
          actions={
            <div className="flex flex-wrap items-center gap-2">
              <Badge>{PROPOSAL_STATUS_LABEL[prop.status as ProposalStatusKey]}</Badge>
              <CopyProposalButton text={text.replace(/^# /, "")} />
              <a href={`/api/crm/propostas/${prop.id}/pdf`} className={bv({ variant: "secondary" })}>Baixar PDF</a>
              <Link href={`/crm/${leadId.data}`} className={bv({ variant: "ghost" })}>Voltar à oportunidade</Link>
            </div>
          }
        />
        <Card><CardBody><p className="whitespace-pre-wrap break-words text-sm">{text.replace(/^# .*\n\n/, "")}</p></CardBody></Card>
      </div>
    );
  }
  return (
    <div className="mx-auto max-w-3xl">
      <PageHeader title="Editar proposta" description={data.lead.name} />
      <ProposalForm leadId={leadId.data} proposalId={prop.id} initial={{ title: prop.title, amount: prop.amount.toString().replace(".", ","), description: prop.description ?? "", validUntil: prop.validUntil ? dateToYmd(prop.validUntil) : "" }} />
    </div>
  );
}
