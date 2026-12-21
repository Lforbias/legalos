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
import { ApproveConfidentButton, ReviewList, RoutineButtons } from "@/modules/finance/books-ui";
import { FinanceNav } from "@/modules/finance/finance-nav";
import { can } from "@/server/context";
import { assistantOverview, listReviewItems, REVIEW_KIND_LABEL } from "@/server/services/bpo.service";
import { listCategories } from "@/server/services/finance.service";
import { requireTenant } from "@/server/session";
import type { ReviewKind } from "@prisma/client";

export const metadata: Metadata = { title: "Assistente de BPO financeiro" };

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

export default async function BpoAssistantPage({ searchParams }: { searchParams: Promise<{ tipo?: string; ver?: string; regime?: string; iss?: string }> }) {
  const { ctx } = await requireTenant();
  if (!can(ctx, "finance:read")) return <AccessDenied />;
  const sp = await searchParams;
  const kind = KINDS.find((k) => k === sp.tipo);
  const done = sp.ver === "tratados";
  const regime = sp.regime === "PRESUMIDO" ? "PRESUMIDO" : "SIMPLES_IV";
  const issBp = Math.min(500, Math.max(200, Math.round(Number((sp.iss ?? "3").replace(",", ".")) * 100) || 300));
  const canWrite = can(ctx, "finance:write");
  const [ov, items, categories, clients] = await Promise.all([
    assistantOverview(ctx, { regime, issBp }),
    listReviewItems(ctx, { status: done ? "DONE" : "PENDING", kind }),
    listCategories(ctx),
    db.client.findMany({ where: { organizationId: ctx.organizationId, deletedAt: null }, select: { id: true, name: true }, orderBy: { name: "asc" }, take: 500 }),
  ]);
  const confident = items.filter((i) => i.kind === "CLASSIFY_STATEMENT_LINE" && (i.confidence ?? 0) >= 90).length;
  const cashBad = Boolean(ov.cash.firstNegative);
  const href = (q: Record<string, string | undefined>) => {
    const p = new URLSearchParams();
    for (const [k, v] of Object.entries({ tipo: sp.tipo, ver: sp.ver, regime: sp.regime, iss: sp.iss, ...q })) if (v) p.set(k, v);
    const s = p.toString();
    return `/financeiro/assistente${s ? `?${s}` : ""}`;
  };

  return (
    <div className="mx-auto max-w-6xl space-y-4">
      <PageHeader
        title="Assistente de BPO financeiro"
        description="Ele confere o extrato, cobra o que está atrasado, aponta o que falta e avisa do caixa. Nada é lançado, cancelado ou cobrado sem a sua decisão — e cada correção ensina o assistente."
        actions={<RoutineButtons canWrite={canWrite} />}
      />
      <FinanceNav current="assistente" />

      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <Stat label="Aguardando você" value={String(ov.total)} hint={ov.lastRun ? `Última rotina: ${formatDateTime(new Date(ov.lastRun.at), ctx.timezone)}` : "A rotina ainda não rodou"} />
        <Stat label="Caixa projetado (45 dias)" value={formatMoneyBR(ov.cash.endBalance)} tone={cashBad ? "danger" : "success"} hint={cashBad ? `Fica negativo ${ov.cash.firstNegative === "hoje" ? "hoje" : `em ${formatYmd(ov.cash.firstNegative!)}`}` : `Hoje ${formatMoneyBR(ov.cash.start)}; mínimo ${formatMoneyBR(ov.cash.minBalance)}`} />
        <Stat label="Honorários em atraso" value={formatMoneyBR(ov.overdueReceivable.total)} tone={ov.overdueReceivable.count ? "danger" : undefined} hint={`${ov.overdueReceivable.count} título(s)`} />
        <Stat label="Resultado do mês (competência)" value={formatMoneyBR(ov.monthResult)} tone={Number(ov.monthResult) < 0 ? "danger" : "success"} hint={`Receitas ${formatMoneyBR(ov.monthRevenue)} · despesas ${formatMoneyBR(ov.monthExpense)}`} />
      </div>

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
          empty={done ? "Nada tratado ainda." : "Tudo em dia. Rode a rotina para o assistente conferir de novo."}
        />
      </Card>

      <Card>
        <CardHeader title="Imposto do mês (estimativa)" description="Cálculo orientativo sobre a receita por competência. Não substitui o contador." />
        <CardBody className="space-y-3">
          <form method="get" className="flex flex-wrap items-end gap-3 text-sm">
            <label className="space-y-1"><span className="block text-xs text-muted">Regime</span>
              <select name="regime" defaultValue={regime} className="h-9 rounded-lg border border-border bg-bg/45 px-3"><option value="SIMPLES_IV">Simples Nacional (Anexo IV)</option><option value="PRESUMIDO">Lucro presumido</option></select>
            </label>
            <label className="space-y-1"><span className="block text-xs text-muted">ISS (%) — só no presumido</span>
              <input name="iss" defaultValue={String(issBp / 100).replace(".", ",")} className="h-9 w-20 rounded-lg border border-border bg-bg/45 px-3" inputMode="decimal" />
            </label>
            <button type="submit" className="h-9 rounded-lg border border-border px-3 hover:bg-surface-2">Recalcular</button>
          </form>
          <div className="flex flex-wrap items-baseline gap-3">
            <span className="text-2xl font-semibold tabular-nums">{formatMoneyBR(ov.tax.total)}</span>
            <Badge tone="info">{ov.tax.effectivePct.toFixed(2).replace(".", ",")}% da receita</Badge>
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
