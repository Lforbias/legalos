import type { Metadata } from "next";
import { AccessDenied } from "@/components/layout/access-denied";
import { PageHeader } from "@/components/layout/page-header";
import { Card, CardBody } from "@/components/ui/card";
import { CalculatorForm } from "@/modules/calculos/calculator-form";
import { CALC_KINDS, CALC_KIND_LABEL, calcKindEnabled, type CalcKind } from "@/modules/calculos/schemas";
import { todayYmd } from "@/lib/dates/ymd";
import { caseVisibility } from "@/server/services/case.service";
import { can } from "@/server/context";
import { db } from "@/lib/db/client";
import { requireTenant } from "@/server/session";

export const metadata: Metadata = { title: "Novo cálculo" };

export default async function NovoCalculoPage({ searchParams }: { searchParams: Promise<{ tipo?: string; processo?: string }> }) {
  const { ctx } = await requireTenant();
  if (!can(ctx, "cases:read")) return <AccessDenied />;
  const sp = await searchParams;
  const kind = (CALC_KINDS as readonly string[]).includes(sp.tipo ?? "") && calcKindEnabled(sp.tipo as CalcKind) ? (sp.tipo as CalcKind) : "JF_ATRASADOS";
  const caseId = /^[0-9a-f-]{36}$/i.test(sp.processo ?? "") ? sp.processo! : null;
  const c = caseId ? await db.case.findFirst({ where: { AND: [{ id: caseId, organizationId: ctx.organizationId, deletedAt: null }, caseVisibility(ctx)] }, select: { id: true, title: true, number: true, claimValue: true, distributedAt: true, parties: { select: { role: true, name: true } } } }) : null;
  // o que o processo já sabe entra preenchido (dá para editar)
  const author = c?.parties.filter((p) => p.role === "PLAINTIFF").map((p) => p.name).join(", ") ?? "";
  const filed = c?.distributedAt?.toISOString().slice(0, 10) ?? "";
  const claim = c?.claimValue ? Number(c.claimValue).toFixed(2).replace(".", ",") : "";
  const defaults: Record<string, string> = c ? { processo: c.number ?? c.title, autor: author, reclamante: author, ajuizamento: filed } : {};
  const firstRow: Record<string, string> | undefined = kind === "TJSP" && claim ? { descricao: "Valor da causa", valor: claim, vencimento: filed } : undefined;
  return (
    <div className="mx-auto max-w-4xl">
      <PageHeader title={CALC_KIND_LABEL[kind]} description="Preencha os dados e confira o resultado antes de salvar." />
      <Card><CardBody><CalculatorForm key={kind} today={todayYmd(ctx.timezone)} kind={kind} caseId={c?.id ?? null} defaults={defaults} firstRow={firstRow} canCreateDeadline={can(ctx, "deadlines:write")} caseLabel={c ? `${c.title}${c.number ? ` (${c.number})` : ""}` : undefined} /></CardBody></Card>
    </div>
  );
}
