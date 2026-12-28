import type { Metadata } from "next";
import Link from "next/link";
import { AccessDenied } from "@/components/layout/access-denied";
import { PageHeader } from "@/components/layout/page-header";
import { Alert } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Card, CardBody, CardHeader } from "@/components/ui/card";
import { db } from "@/lib/db/client";
import { formatDateTime } from "@/lib/dates/format";
import { formatYmd } from "@/lib/dates/ymd";
import { formatMoneyBR } from "@/lib/validation/money";
import { ApproveConfidentButton, CheckNowButton, ReviewList, RoutineButtons } from "@/modules/finance/books-ui";
import { FinanceNav } from "@/modules/finance/finance-nav";
import { can } from "@/server/context";
import { assistantOverview, listReviewItems, REVIEW_KIND_LABEL } from "@/server/services/bpo.service";
import { cashLeft } from "@/lib/finance/money";
import { financeSummary, listCategories } from "@/server/services/finance.service";
import { requireTenant } from "@/server/session";
import type { ReviewKind } from "@prisma/client";
import { plural } from "@/lib/format/plural";

export const metadata: Metadata = { title: "Assistente financeiro" };

const KINDS = Object.keys(REVIEW_KIND_LABEL) as ReviewKind[];

function Stat({ label, value, hint, tone }: { label: string; value: string; hint?: string; tone?: "danger" | "success" }) {
  return (
    <Card>
      <CardBody>
        <p className="text-xs text-muted">{label}</p>
        <p className={`mt-1 text-xl font-semibold tabular-nums ${tone === "danger" ? "text-danger" : tone === "success" ? "text-success" : ""}`}>{value}</p>
        {hint ? <p className="mt-1 text-xs text-muted">{hint}</p> : null}
      </CardBody>
    </Card>
  );
}

/** Fila vazia não quer dizer "em dia": sem rotina rodada ou com atraso em aberto, a tela diz isso. */
function EmptyQueue({ ran, overdue, canWrite }: { ran: boolean; overdue: number; canWrite: boolean }) {
  const late = overdue === 1 ? "Há 1 honorário atrasado." : `Há ${overdue} honorários atrasados.`;
  if (ran && !overdue) return <>Tudo em dia. Rode a rotina para o assistente conferir de novo.</>;
  return (
    <span className="flex flex-col items-center gap-2">
      <span>{ran ? `Nenhum item na fila. ${late}` : `A rotina ainda não rodou.${overdue ? ` ${late}` : ""}`}</span>
      {overdue ? <Link href="/financeiro/lancamentos?tipo=receber&status=vencido" className="text-primary-text underline">Ver atrasados</Link> : null}
      {!ran && canWrite ? <CheckNowButton /> : null}
    </span>
  );
}

export default async function BpoAssistantPage({ searchParams }: { searchParams: Promise<{ tipo?: string; ver?: string; regime?: string; iss?: string; base?: string }> }) {
  const { ctx } = await requireTenant();
  if (!can(ctx, "finance:read")) return <AccessDenied />;
  const sp = await searchParams;
  const kind = KINDS.find((k) => k === sp.tipo);
  const done = sp.ver === "tratados";
  const regime = sp.regime === "PRESUMIDO" ? "PRESUMIDO" : "SIMPLES_IV";
  const issBp = Math.min(500, Math.max(200, Math.round(Number((sp.iss ?? "3").replace(",", ".")) * 100) || 300));
  const base = sp.base === "recebido" ? "RECEBIDO" : "COMPETENCIA";
  const canWrite = can(ctx, "finance:write");
  const [ov, items, categories, summary] = await Promise.all([
    assistantOverview(ctx, { regime, issBp, base }),
    listReviewItems(ctx, { status: done ? "DONE" : "PENDING", kind }),
    listCategories(ctx),
    financeSummary(ctx),
  ]);
  // só os nomes dos clientes já sugeridos; os demais vêm da busca no próprio campo
  const suggested = items.flatMap((i) => { const id = (i.suggestion as { clientId?: unknown } | null)?.clientId; return typeof id === "string" ? [id] : []; });
  const clients = suggested.length ? await db.client.findMany({ where: { organizationId: ctx.organizationId, deletedAt: null, id: { in: suggested } }, select: { id: true, name: true } }) : [];
  const left = cashLeft(summary.receivedThisMonth, summary.paidThisMonth);
  const confident = items.filter((i) => i.kind === "CLASSIFY_STATEMENT_LINE" && (i.confidence ?? 0) >= 90).length;
  const cashBad = Boolean(ov.cash.firstNegative);
  const href = (q: Record<string, string | undefined>) => {
    const p = new URLSearchParams();
    for (const [k, v] of Object.entries({ tipo: sp.tipo, ver: sp.ver, regime: sp.regime, iss: sp.iss, base: sp.base, ...q })) if (v) p.set(k, v);
    const s = p.toString();
    return `/financeiro/assistente${s ? `?${s}` : ""}`;
  };

  return (
    <div className="mx-auto max-w-7xl space-y-4">
      <PageHeader
        title="Assistente financeiro"
        description="Ele confere o extrato, cobra o que está atrasado, aponta o que falta e avisa do caixa. Nada é lançado, cancelado ou cobrado sem a sua decisão — e cada correção ensina o assistente."
        actions={<RoutineButtons canWrite={canWrite} />}
      />
      <FinanceNav current="assistente" />

      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
        <Stat label="Aguardando você" value={String(ov.total)} hint={ov.lastRun ? `Última rotina: ${formatDateTime(new Date(ov.lastRun.at), ctx.timezone)}` : "A rotina ainda não rodou"} />
        <Stat label="Caixa projetado (45 dias)" value={formatMoneyBR(ov.cash.endBalance)} tone={cashBad ? "danger" : "success"} hint={cashBad ? `Fica negativo ${ov.cash.firstNegative === "hoje" ? "hoje" : `em ${formatYmd(ov.cash.firstNegative!)}`}` : `Hoje ${formatMoneyBR(ov.cash.start)}; mínimo ${formatMoneyBR(ov.cash.minBalance)}`} />
        <Stat label="Honorários em atraso" value={formatMoneyBR(ov.overdueReceivable.total)} tone={ov.overdueReceivable.count ? "danger" : undefined} hint={`${ov.overdueReceivable.count} ${plural(ov.overdueReceivable.count, "título", "títulos")}`} />
        <Stat label="Faturado no mês" value={formatMoneyBR(ov.monthRevenue)} hint={`Lançado no mês, mesmo sem ter entrado. Despesas lançadas ${formatMoneyBR(ov.monthExpense)}`} />
        <Stat label="Sobrou no caixa" value={formatMoneyBR(left)} tone={Number(left) < 0 ? "danger" : "success"} hint={`Recebido ${formatMoneyBR(summary.receivedThisMonth)} − pago ${formatMoneyBR(summary.paidThisMonth)}`} />
      </div>

      {Number(ov.cash.overdueLeftOut) > 0 ? (
        <Alert tone="warning">Caixa projetado sem contar {formatMoneyBR(ov.cash.overdueLeftOut)} atrasados a receber. <Link href="/financeiro/lancamentos?tipo=receber&status=vencido" className="underline">Ver atrasados</Link></Alert>
      ) : null}
      <details className="text-sm">
        <summary className="cursor-pointer text-muted">Ver a conta do caixa projetado</summary>
        <p className="mt-1 tabular-nums">Hoje {formatMoneyBR(ov.cash.start)} + a receber {formatMoneyBR(ov.cash.toReceive)} − a pagar (inclui vencidos) {formatMoneyBR(ov.cash.toPay)} = {formatMoneyBR(ov.cash.endBalance)}</p>
      </details>

      <Card>
        <CardHeader
          title={done ? "Itens já tratados" : "Fila de revisão"}
          description={done ? "Tudo que você aprovou, recusou ou dispensou, e o que se resolveu sozinho." : "Cada item traz a proposta do assistente e o motivo. Aprove, corrija ou dispense."}
          action={<div className="flex items-center gap-2">{!done && canWrite ? <ApproveConfidentButton count={confident} /> : null}<Link className="text-sm text-primary-text underline" href={href({ ver: done ? undefined : "tratados", tipo: undefined })}>{done ? "Ver pendentes" : "Ver tratados"}</Link></div>}
        />
        {!done ? (
          <nav aria-label="Tipos" className="flex flex-wrap gap-1.5 border-b border-border px-5 py-3">
            <Link href={href({ tipo: undefined })} className={`rounded-full border px-3 py-1 text-xs ${!kind ? "border-primary bg-info-bg text-primary-text" : "border-border text-muted"}`}>Todos ({ov.total})</Link>
            {KINDS.map((k) => (ov.counts[k] ? (
              <Link key={k} href={href({ tipo: k })} className={`rounded-full border px-3 py-1 text-xs ${kind === k ? "border-primary bg-info-bg text-primary-text" : "border-border text-muted"}`}>{REVIEW_KIND_LABEL[k]} ({ov.counts[k]})</Link>
            ) : null))}
          </nav>
        ) : null}
        <ReviewList
          items={items.map((i) => ({ id: i.id, kind: i.kind, title: i.title, detail: done && i.resolutionNote ? `${i.status === "APPROVED" ? "Aprovado" : i.status === "REJECTED" ? "Recusado" : "Dispensado"} — ${i.resolutionNote}` : i.detail, confidence: i.confidence, amount: i.amount, suggestion: i.suggestion, createdAt: i.createdAt.toISOString() }))}
          categories={categories.map((c) => ({ id: c.id, name: c.name }))}
          clients={clients}
          canWrite={canWrite && !done}
          empty={done ? "Nada tratado ainda." : <EmptyQueue ran={Boolean(ov.lastRun)} overdue={ov.overdueReceivable.count} canWrite={canWrite} />}
        />
      </Card>

      <Card>
        <CardHeader title="Imposto do mês (estimativa)" description={`Cálculo orientativo sobre ${base === "RECEBIDO" ? "o que foi recebido no mês" : "a receita lançada no mês (competência)"}. Não substitui o contador.`} />
        <CardBody className="space-y-3">
          <form method="get" className="flex flex-wrap items-end gap-3 text-sm">
            <label className="space-y-1"><span className="block text-xs text-muted">Regime</span>
              <select name="regime" defaultValue={regime} className="h-9 rounded-lg border border-border bg-bg/45 px-3"><option value="SIMPLES_IV">Simples Nacional (Anexo IV)</option><option value="PRESUMIDO">Lucro presumido</option></select>
            </label>
            <label className="space-y-1"><span className="block text-xs text-muted">ISS (%) — só no presumido</span>
              <input name="iss" defaultValue={String(issBp / 100).replace(".", ",")} className="h-9 w-20 rounded-lg border border-border bg-bg/45 px-3" inputMode="decimal" />
            </label>
            <label className="space-y-1"><span className="block text-xs text-muted">Calcular sobre</span>
              <select name="base" defaultValue={sp.base === "recebido" ? "recebido" : "competencia"} className="h-9 rounded-lg border border-border bg-bg/45 px-3"><option value="competencia">O que foi lançado (competência)</option><option value="recebido">O que foi recebido</option></select>
            </label>
            <button type="submit" className="h-9 rounded-lg border border-border px-3 hover:bg-surface-2">Recalcular</button>
          </form>
          <p className="text-sm" data-testid="tax-base">
            {base === "RECEBIDO"
              ? `Base do cálculo: ${formatMoneyBR(ov.tax.baseAmount)} recebidos neste mês.`
              : `Base do cálculo: ${formatMoneyBR(ov.tax.baseAmount)} lançados com emissão neste mês. Recebido no mês: ${formatMoneyBR(ov.tax.received)}.`}
          </p>
          {base === "COMPETENCIA" && Number(ov.tax.futureDue) > 0 ? (
            <Alert tone="warning">Dessa base, {formatMoneyBR(ov.tax.futureDue)} são parcelas que vencem em meses futuros.</Alert>
          ) : null}
          <div className="flex flex-wrap items-baseline gap-3">
            <span className="text-2xl font-semibold tabular-nums">{formatMoneyBR(ov.tax.total)}</span>
            <Badge tone="info">{ov.tax.effectivePct.toFixed(2).replace(".", ",")}% da base</Badge>
            <span className="text-xs text-muted">vence todo dia {ov.tax.dueDay} do mês seguinte · receita dos últimos 12 meses {formatMoneyBR(ov.tax.rbt12)}</span>
          </div>
          {ov.tax.lines.length > 1 ? (
            <ul className="divide-y divide-border rounded-lg border border-border text-sm">
              {ov.tax.lines.map((l) => <li key={l.name} className="flex justify-between gap-3 px-3 py-1.5"><span>{l.name}</span><span className="tabular-nums">{formatMoneyBR(l.amount)}</span></li>)}
            </ul>
          ) : null}
          {ov.tax.notes.map((n) => <Alert key={n} tone="info">{n}</Alert>)}
        </CardBody>
      </Card>
    </div>
  );
}
