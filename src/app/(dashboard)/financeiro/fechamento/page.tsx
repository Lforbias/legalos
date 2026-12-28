import type { Metadata } from "next";
import Link from "next/link";
import { CheckCircle2, CircleAlert, CircleX } from "lucide-react";
import { AccessDenied } from "@/components/layout/access-denied";
import { PageHeader } from "@/components/layout/page-header";
import { Badge } from "@/components/ui/badge";
import { Card, CardBody, CardHeader } from "@/components/ui/card";
import { formatMoneyBR } from "@/lib/validation/money";
import { ClosePanel } from "@/modules/finance/books-ui";
import { FinanceNav } from "@/modules/finance/finance-nav";
import { can } from "@/server/context";
import { listPeriods, periodChecklist } from "@/server/services/ledger.service";
import { requireTenant } from "@/server/session";
import { todayYmd } from "@/lib/dates/ymd";
import { addMonthsClamped } from "@/lib/finance/money";

export const metadata: Metadata = { title: "Fechamento do mês" };

const label = (m: string) => `${m.slice(5)}/${m.slice(0, 4)}`;

export default async function ClosingPage({ searchParams }: { searchParams: Promise<{ mes?: string }> }) {
  const { ctx } = await requireTenant();
  if (!can(ctx, "finance:read")) return <AccessDenied />;
  const { mes } = await searchParams;
  const today = todayYmd(ctx.timezone);
  const month = typeof mes === "string" && /^\d{4}-(0[1-9]|1[0-2])$/.test(mes) ? mes : addMonthsClamped(`${today.slice(0, 7)}-01`, -1).slice(0, 7);
  const [periods, check] = await Promise.all([listPeriods(ctx), periodChecklist(ctx, month)]);
  return (
    <div className="mx-auto max-w-7xl space-y-4">
      <PageHeader title="Fechamento do mês" description="Feche o mês quando o extrato estiver conciliado e a fila do assistente limpa. Mês fechado fica imutável e gera o pacote do contador." />
      <FinanceNav current="fechamento" />
      <div className="grid gap-4 lg:grid-cols-[260px_1fr]">
        <Card>
          <CardHeader title="Meses" />
          <ul className="divide-y divide-border">
            {/* o mês em conferência aparece sempre na lista, mesmo sem movimento */}
            {(periods.some((p) => p.month === month) ? periods : [...periods, { month, status: check.status, current: month === today.slice(0, 7) }].sort((a, b) => b.month.localeCompare(a.month))).map((p) => (
              <li key={p.month}>
                <Link href={`/financeiro/fechamento?mes=${p.month}`} aria-current={p.month === month ? "page" : undefined} className={`flex items-center justify-between px-4 py-2.5 text-sm hover:bg-surface-2 ${p.month === month ? "bg-surface-2 font-medium" : ""}`}>
                  <span>{label(p.month)}{p.current ? <span className="text-xs text-muted"> (atual)</span> : null}</span>
                  <Badge tone={p.status === "CLOSED" ? "success" : "neutral"}>{p.status === "CLOSED" ? "Fechado" : "Aberto"}</Badge>
                </Link>
              </li>
            ))}
          </ul>
        </Card>
        <div className="space-y-4">
          <Card>
            <CardHeader
              title={`Conferência de ${label(month)}`}
              description={check.status === "CLOSED" ? `Fechado em ${check.closedAt ? new Date(check.closedAt).toLocaleDateString("pt-BR", { timeZone: ctx.timezone }) : "—"}.` : "Itens em vermelho bloqueiam o fechamento; os amarelos são avisos."}
              action={<a className="text-sm text-primary-text underline" href={`/api/financeiro/pacote-contador?mes=${month}`}>Baixar pacote do contador</a>}
            />
            <div className="border-b border-border px-5 py-3"><ClosePanel month={month} status={check.status} canClose={check.canClose} noMovement={check.noMovement} canManage={can(ctx, "finance:manage")} /></div>
            <ul className="divide-y divide-border">
              {check.checks.map((c) => (
                <li key={c.key} className="flex items-start gap-3 px-5 py-3">
                  {c.ok ? <CheckCircle2 aria-hidden className="mt-0.5 size-4 text-success" /> : c.blocker ? <CircleX aria-hidden className="mt-0.5 size-4 text-danger" /> : <CircleAlert aria-hidden className="mt-0.5 size-4 text-warning" />}
                  <div className="min-w-0 flex-1">
                    <p className="text-sm font-medium">{c.label}</p>
                    <p className="text-xs text-muted">{c.detail}{c.href && !c.ok ? <> <Link className="text-primary-text underline" href={c.href}>Resolver</Link></> : null}</p>
                  </div>
                </li>
              ))}
            </ul>
          </Card>
          {periods.find((p) => p.month === month)?.snapshot ? (
            <Card>
              <CardHeader title="Números no fechamento" description="Guardados no dia do fechamento, para conferência futura." />
              <CardBody>
                {(() => {
                  const s = periods.find((p) => p.month === month)!.snapshot!;
                  return (
                    <dl className="grid gap-3 text-sm sm:grid-cols-4">
                      <div><dt className="text-xs text-muted">Receitas</dt><dd className="tabular-nums">{formatMoneyBR(s.revenue)}</dd></div>
                      <div><dt className="text-xs text-muted">Despesas</dt><dd className="tabular-nums">{formatMoneyBR(s.expense)}</dd></div>
                      <div><dt className="text-xs text-muted">Resultado</dt><dd className="font-medium tabular-nums">{formatMoneyBR(s.result)}</dd></div>
                      <div><dt className="text-xs text-muted">Débitos = Créditos</dt><dd className="tabular-nums">{formatMoneyBR(s.debit)}</dd></div>
                    </dl>
                  );
                })()}
              </CardBody>
            </Card>
          ) : null}
        </div>
      </div>
    </div>
  );
}
