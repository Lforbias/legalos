import type { Metadata } from "next";
import Link from "next/link";
import { AccessDenied } from "@/components/layout/access-denied";
import { PageHeader } from "@/components/layout/page-header";
import { Button } from "@/components/ui/button";
import { Card, CardBody, CardHeader } from "@/components/ui/card";
import { Input, Select } from "@/components/ui/form";
import { todayYmd } from "@/lib/dates/ymd";
import {
  PROJECTION_GROUP_LABEL,
  PROJECTION_GROUPS,
  defaultProjectionRange,
  isProjectionDate,
  parseProjectionRange,
  projectionGroup,
  listProjectionBuckets,
} from "@/lib/finance/projection-series";
import { formatMoneyBR } from "@/lib/validation/money";
import { uuidSchema } from "@/lib/validation/common";
import { NotFoundError } from "@/lib/permissions/check";
import { FinanceNav } from "@/modules/finance/finance-nav";
import { ProjectionPayablesChart } from "@/modules/finance/projection-chart";
import { can } from "@/server/context";
import { projectedPayablesReceivables } from "@/server/services/finance-report.service";
import { listAccounts } from "@/server/services/finance.service";
import { requireTenant } from "@/server/session";

export const metadata: Metadata = { title: "Projeção" };

function money(value: string) {
  return value.startsWith("-") ? `−${formatMoneyBR(value.slice(1))}` : formatMoneyBR(value);
}

function Stat({ label, value, id, tone }: { label: string; value: string; id: string; tone?: "danger" | "success" }) {
  return (
    <Card>
      <CardBody>
        <p className="text-xs text-muted">{label}</p>
        <p data-testid={id} className={`mt-1 text-xl font-semibold tabular-nums ${tone === "danger" ? "text-danger" : tone === "success" ? "text-success" : value.startsWith("-") ? "text-danger" : ""}`}>{money(value)}</p>
      </CardBody>
    </Card>
  );
}

export default async function ProjectionPage({ searchParams }: { searchParams: Promise<{ de?: string; ate?: string; agrupar?: string; conta?: string }> }) {
  const { ctx } = await requireTenant();
  if (!can(ctx, "finance:read")) return <AccessDenied />;
  const sp = await searchParams;
  const today = todayYmd(ctx.timezone);
  const defaults = defaultProjectionRange(today);
  const group = projectionGroup(sp.agrupar);
  const range = parseProjectionRange(sp.de, sp.ate, today);
  const from = "error" in range ? (sp.de && isProjectionDate(sp.de) ? sp.de : defaults.from) : range.from;
  const to = "error" in range ? (sp.ate && isProjectionDate(sp.ate) ? sp.ate : defaults.to) : range.to;
  const accountId = sp.conta && uuidSchema.safeParse(sp.conta).success ? sp.conta : "";
  const badAccount = Boolean(sp.conta) && !accountId;
  const accounts = await listAccounts(ctx, { includeInactive: true });
  const buckets = "error" in range ? range : listProjectionBuckets(range.from, range.to, group);
  const rangeError = "error" in buckets ? buckets.error : null;
  // só "conta não encontrada" vira aviso; qualquer outra falha sobe para a tela de erro
  const series = !rangeError && !badAccount && !("error" in range)
    ? await projectedPayablesReceivables(ctx, { from: range.from, to: range.to, group, accountId: accountId || undefined }).catch((error) => {
        if (error instanceof NotFoundError) return null;
        throw error;
      })
    : null;
  const empty = series ? series.receivableTotal === "0.00" && series.payableTotal === "0.00" : false;
  const chartData = series?.points.map((p) => ({ label: p.label, receivable: Number(p.receivable), payable: Number(p.payable) })) ?? [];

  return (
    <div className="mx-auto max-w-7xl">
      <PageHeader title="Projeção" description="Contas a pagar e a receber ainda em aberto, pelo vencimento. O período pode ir para o futuro." />
      <FinanceNav current="projecao" />

      <Card className="mb-4">
        <CardHeader title="Consultar" description="Escolha o intervalo, o agrupamento e, se quiser, uma conta." />
        <CardBody>
          <form method="get" className="grid gap-3" aria-label="Filtros da projeção">
            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
              <label className="grid gap-1 text-sm">
                <span className="text-muted">Data inicial</span>
                <Input id="de" name="de" type="date" defaultValue={from} required aria-label="Data inicial" />
              </label>
              <label className="grid gap-1 text-sm">
                <span className="text-muted">Data final</span>
                <Input id="ate" name="ate" type="date" defaultValue={to} required aria-label="Data final" />
              </label>
              <label className="grid gap-1 text-sm">
                <span className="text-muted">Agrupar por</span>
                <Select name="agrupar" defaultValue={group} aria-label="Agrupar por">
                  {PROJECTION_GROUPS.map((g) => <option key={g} value={g}>{PROJECTION_GROUP_LABEL[g]}</option>)}
                </Select>
              </label>
              <label className="grid gap-1 text-sm">
                <span className="text-muted">Conta</span>
                <Select name="conta" defaultValue={accountId} aria-label="Conta">
                  <option value="">Todas as contas</option>
                  {accounts.map((a) => <option key={a.id} value={a.id}>{a.name}{a.active ? "" : " (inativa)"}</option>)}
                </Select>
              </label>
            </div>
            <div>
              <Button type="submit">Ver projeção</Button>
            </div>
          </form>
        </CardBody>
      </Card>

      {rangeError ? (
        <p role="alert" className="text-sm text-danger">{rangeError}</p>
      ) : !series ? (
        <p role="alert" className="text-sm text-danger">Conta não encontrada.</p>
      ) : (
        <>
          <div className="mb-4 grid gap-3 sm:grid-cols-3">
            <Stat id="proj-receber" label="A receber projetado" value={series.receivableTotal} tone="success" />
            <Stat id="proj-pagar" label="A pagar projetado" value={series.payableTotal} tone="danger" />
            <Stat id="proj-diferenca" label="Diferença (receber − pagar)" value={series.difference} />
          </div>

          {series.overdue.receivable.count + series.overdue.payable.count > 0 ? (
            <Card className="mb-4">
              <CardHeader
                title="Vencidos em aberto"
                description={from < today
                  ? "Tudo o que venceu antes de hoje e segue em aberto. A parte com vencimento dentro do período escolhido também está somada acima."
                  : "Venceram antes de hoje e seguem em aberto. Não estão somados na projeção acima."}
              />
              <CardBody>
                <dl className="grid gap-3 sm:grid-cols-2">
                  {([
                    ["receivable", "A receber vencido", "receber", "proj-vencido-receber"],
                    ["payable", "A pagar vencido", "pagar", "proj-vencido-pagar"],
                  ] as const).map(([side, label, tipo, id]) => {
                    const { total, count } = series.overdue[side];
                    return (
                      <div key={side}>
                        <dt className="text-xs text-muted">{label}</dt>
                        <dd data-testid={id} className={`text-lg font-semibold tabular-nums ${count ? "text-danger" : ""}`}>{money(total)}</dd>
                        <dd className="text-xs text-muted">
                          {count} {count === 1 ? "lançamento" : "lançamentos"}
                          {count && !accountId ? <>{" · "}<Link href={`/financeiro/lancamentos?status=vencido&tipo=${tipo}`} className="underline">ver lista</Link></> : null}
                        </dd>
                      </div>
                    );
                  })}
                </dl>
              </CardBody>
            </Card>
          ) : null}

          <Card>
            <CardHeader title="A pagar e a receber projetados" description="Cada ponto soma o saldo em aberto com vencimento naquele ano, mês, semana ou dia. Títulos pagos ou cancelados não entram." />
            <CardBody>
              {empty ? <p className="mb-3 text-sm text-muted">Nenhum saldo em aberto neste período.</p> : null}
              <ProjectionPayablesChart data={chartData} />
              <details className="mt-3 text-sm">
                <summary className="cursor-pointer text-muted">Ver em tabela</summary>
                <div className="mt-2 overflow-x-auto">
                  <table className="w-full text-sm tabular-nums">
                    <thead className="text-left text-xs text-muted">
                      <tr>
                        <th className="py-2 pr-3 font-medium">Período</th>
                        <th className="py-2 pr-3 text-right font-medium">A receber</th>
                        <th className="py-2 text-right font-medium">A pagar</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-border">
                      {series.points.map((p) => (
                        <tr key={p.key}>
                          <td className="py-1.5 pr-3">{p.label}</td>
                          <td className="py-1.5 pr-3 text-right">{formatMoneyBR(p.receivable)}</td>
                          <td className="py-1.5 text-right">{formatMoneyBR(p.payable)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </details>
            </CardBody>
          </Card>
        </>
      )}
    </div>
  );
}
