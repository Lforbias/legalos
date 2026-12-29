import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { AccessDenied } from "@/components/layout/access-denied";
import { PageHeader } from "@/components/layout/page-header";
import { Badge } from "@/components/ui/badge";
import { Button, buttonVariants } from "@/components/ui/button";
import { Card, CardBody, CardHeader } from "@/components/ui/card";
import { Input } from "@/components/ui/form";
import { dateToYmd, formatYmd } from "@/lib/dates/ymd";
import { NotFoundError } from "@/lib/permissions/check";
import { uuidSchema } from "@/lib/validation/common";
import { formatMoneyBR } from "@/lib/validation/money";
import { fromCents, toCents } from "@/lib/finance/money";
import { FEE_KIND_LABEL } from "@/modules/cases/case-extras-schemas";
import { FeeForm, FeeRegister, RemoveFee } from "@/modules/cases/more-ui";
import { FinanceNav } from "@/modules/finance/finance-nav";
import { QuickPixButton } from "@/modules/finance/pix-itau-ui";
import { ScreenExport } from "@/modules/export/screen-export";
import { can, type TenantContext } from "@/server/context";
import { listCaseFees, listFeeBoard } from "@/server/services/case-extras.service";
import { getCase } from "@/server/services/case.service";
import { pixQuickChargeInfo } from "@/server/services/fee-pix-itau.service";
import { listEntries } from "@/server/services/finance.service";
import { requireTenant } from "@/server/session";

export const metadata: Metadata = { title: "Honorários" };

type Fee = { id: string; kind: string; description: string; amount: string | null; percent: string | null; notes: string | null };
type Receivable = { id: string; description: string; dueDate: Date; amount: { toString(): string }; clientName?: string | null };
type Pix = Record<string, { openPix: boolean }>;

function Fees({ caseId, fees, canEdit, billing = false }: { caseId: string; fees: Fee[]; canEdit: boolean; billing?: boolean }) {
  if (!fees.length) return (
    <p className="flex flex-wrap items-center gap-2 text-sm text-muted">
      {billing ? "Há cobranças, mas falta registrar o combinado." : "Falta registrar o combinado."}
      {canEdit ? <Link href={`/financeiro/honorarios?processo=${caseId}#registrar`} className={buttonVariants({ variant: "secondary", size: "sm" })}>Registrar o combinado</Link> : null}
    </p>
  );
  return (
    <ul className="divide-y divide-border">
      {fees.map((f) => (
        <li key={f.id} className="flex flex-wrap items-center justify-between gap-2 py-2 text-sm">
          <div><Badge>{FEE_KIND_LABEL[f.kind as keyof typeof FEE_KIND_LABEL] ?? f.kind}</Badge> <span className="ml-1 font-medium">{f.description}</span>{f.notes ? <p className="text-xs text-muted">{f.notes}</p> : null}</div>
          <div className="flex items-center gap-3"><span className="tabular-nums">{f.amount ? formatMoneyBR(f.amount) : ""}{f.amount && f.percent ? " + " : ""}{f.percent ? `${f.percent}%` : ""}</span>{canEdit ? <RemoveFee caseId={caseId} id={f.id} /> : null}</div>
        </li>
      ))}
    </ul>
  );
}

function Receivables({ items, pix }: { items: Receivable[]; pix: Pix }) {
  return (
    <ul className="divide-y divide-border">
      {items.map((e) => (
        <li key={e.id} className="flex flex-wrap items-center justify-between gap-2 py-2 text-sm" data-testid="case-receivable">
          <div className="min-w-0">
            <Link href={`/financeiro/lancamentos/${e.id}`} className="font-medium text-primary-text hover:underline">{e.description}</Link>
            <p className="text-xs text-muted">vence {formatYmd(dateToYmd(e.dueDate))}{e.clientName ? ` · ${e.clientName}` : ""}</p>
          </div>
          <div className="flex items-center gap-3">
            <span className="tabular-nums">{formatMoneyBR(e.amount.toString())}</span>
            {pix[e.id] ? <QuickPixButton entryId={e.id} openPix={pix[e.id]!.openPix} /> : null}
          </div>
        </li>
      ))}
    </ul>
  );
}

/** Visão de um processo só (atalho "Honorários" da página do processo). */
async function OneCase({ ctx, caseId, canEdit }: { ctx: TenantContext; caseId: string; canEdit: boolean }) {
  const found = await Promise.all([getCase(ctx, caseId), listCaseFees(ctx, caseId)]).catch((e) => (e instanceof NotFoundError ? null : Promise.reject(e)));
  if (!found) notFound();
  const [c, data] = found;
  const receivables = await listEntries(ctx, { kind: "RECEIVABLE", caseId, status: "aberto" });
  const pix = await pixQuickChargeInfo(ctx, receivables.items);
  return (
    <div className="space-y-4">
      <p className="text-sm"><Link className="text-primary-text hover:underline" href="/financeiro/honorarios">← Todos os honorários</Link> · <Link className="text-primary-text hover:underline" href={`/processos/${caseId}`}>Abrir o processo</Link>{canEdit && !receivables.total ? <> · <Link className="text-primary-text hover:underline" href={`/financeiro/solicitacoes/nova?processo=${caseId}`}>Pedir lançamento ao Financeiro</Link></> : null}</p>
      <Card>
        <CardHeader title={c.title} description={`Contratado em valor fixo: ${formatMoneyBR(data.contractedFixed)}. Lançado no financeiro: ${formatMoneyBR(data.finance.receivable.total)} (recebido ${formatMoneyBR(data.finance.receivable.paid)}, a receber ${formatMoneyBR(data.finance.receivable.remaining)}).`} />
        <CardBody>
          <Fees caseId={caseId} fees={data.fees} canEdit={canEdit} billing={receivables.items.length > 0} />
          <p className="mt-3 text-xs text-muted">Os valores a receber e as parcelas ficam em <Link className="text-primary-text hover:underline" href={`/financeiro/lancamentos?processo=${caseId}`}>Financeiro › Lançamentos</Link>.</p>
        </CardBody>
      </Card>
      <Card>
        <CardHeader title="A receber deste processo" description="Lançamentos em aberto ligados a este processo. Cobrar no Pix gera o QR Code e o Copia e Cola na conta Itaú do escritório." />
        <CardBody>
          {receivables.items.length === 0 ? <p className="text-sm text-muted">Nenhum lançamento a receber em aberto.</p> : <Receivables items={receivables.items} pix={pix} />}
          {receivables.total > receivables.items.length ? <p className="mt-2 text-xs text-muted">Mostrando {receivables.items.length} de {receivables.total}. <Link className="text-primary-text hover:underline" href={`/financeiro/lancamentos?processo=${caseId}`}>Ver todos</Link></p> : null}
        </CardBody>
      </Card>
      {canEdit ? <Card id="registrar"><CardHeader title="Registrar honorário" /><CardBody><FeeForm caseId={caseId} /></CardBody></Card> : null}
    </div>
  );
}

async function Board({ ctx, q, page, canEdit }: { ctx: TenantContext; q: string; page: number; canEdit: boolean }) {
  const data = await listFeeBoard(ctx, { q, page });
  const pix = await pixQuickChargeInfo(ctx, data.receivables);
  const pages = Math.max(1, Math.ceil(data.total / data.pageSize));
  const link = (p: number) => `/financeiro/honorarios?${new URLSearchParams({ ...(q ? { q } : {}), pagina: String(p) })}`;
  return (
    <div className="space-y-4">
      <form key={q} className="flex gap-2" action="/financeiro/honorarios">
        <Input name="q" defaultValue={q} placeholder="Processo, número ou cliente…" aria-label="Buscar por processo, número ou cliente" />
        <Button type="submit" variant="secondary">Filtrar</Button>
      </form>
      {data.cases.length === 0 ? (q.trim() ? (
        <Card><CardBody className="space-y-3 text-center text-sm text-muted">
          <p>Nada para “{q.trim()}”.</p>
          <Link href="/financeiro/honorarios" className={buttonVariants({ variant: "secondary", size: "sm" })}>Ver todos os honorários</Link>
        </CardBody></Card>
      ) : <p className="text-sm text-muted">Nenhum honorário nem valor a receber de processo encontrado.</p>) : null}
      {data.cases.map((c) => (
        <Card key={c.id} data-testid="fee-case">
          <CardHeader title={c.title} description={[c.clients.join(", ") || "Sem cliente vinculado", c.number, c.receivables.length ? `A receber ${formatMoneyBR(fromCents(c.receivables.reduce((sum, e) => sum + (toCents(e.amount.toString()) ?? 0n) - (toCents(e.paidAmount.toString()) ?? 0n), 0n)))}` : null].filter(Boolean).join(" · ")} action={<Link className="text-sm text-primary-text hover:underline" href={`/financeiro/honorarios?processo=${c.id}`}>Abrir</Link>} />
          <CardBody className="space-y-3">
            <Fees caseId={c.id} fees={c.fees} canEdit={canEdit} billing={c.receivables.length > 0} />
            {c.receivables.length ? <div><p className="text-xs font-medium text-muted">Cobranças em aberto</p><Receivables items={c.receivables} pix={pix} /></div> : null}
          </CardBody>
        </Card>
      ))}
      {pages > 1 ? (
        <p className="flex items-center gap-3 text-sm">
          {data.page > 1 ? <Link className="text-primary-text hover:underline" href={link(data.page - 1)}>Anterior</Link> : null}
          <span className="text-muted">Página {data.page} de {pages}</span>
          {data.page < pages ? <Link className="text-primary-text hover:underline" href={link(data.page + 1)}>Próxima</Link> : null}
        </p>
      ) : null}
      {canEdit ? <Card><CardHeader title="Registrar honorário" /><CardBody><FeeRegister /></CardBody></Card> : null}
    </div>
  );
}

export default async function FeesPage({ searchParams }: { searchParams: Promise<{ processo?: string; q?: string; pagina?: string }> }) {
  const { ctx } = await requireTenant();
  if (!can(ctx, "finance:read")) return <AccessDenied />;
  const sp = await searchParams;
  const canEdit = can(ctx, "cases:write") && can(ctx, "finance:write");
  const one = sp.processo ? uuidSchema.safeParse(sp.processo) : null;
  if (one && !one.success) notFound();
  return (
    <div className="mx-auto max-w-7xl">
      <PageHeader title="Honorários" description="Honorários contratados e cobranças, por processo e cliente." actions={one ? undefined : <ScreenExport params={{ tela: "honorarios", q: sp.q ?? "" }} />} />
      <FinanceNav current="honorarios" />
      {one ? <OneCase ctx={ctx} caseId={one.data} canEdit={canEdit} /> : <Board ctx={ctx} q={sp.q ?? ""} page={Number(sp.pagina) || 1} canEdit={canEdit} />}
    </div>
  );
}
