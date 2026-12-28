import type { Metadata } from "next";
import Link from "next/link";
import { AccessDenied } from "@/components/layout/access-denied";
import { PageHeader } from "@/components/layout/page-header";
import { Badge } from "@/components/ui/badge";
import { buttonVariants as bv } from "@/components/ui/button";
import { Card, CardBody, CardHeader } from "@/components/ui/card";
import { formatYmd } from "@/lib/dates/ymd";
import { formatMoneyBR } from "@/lib/validation/money";
import { HuntIgnoreButton, HuntRestoreButton } from "@/modules/finance/acerto-ui";
import { FinanceNav } from "@/modules/finance/finance-nav";
import { can } from "@/server/context";
import { moneyHunt, type Row } from "@/server/services/money-hunt.service";
import { requireTenant } from "@/server/session";

export const metadata: Metadata = { title: "Dinheiro parado" };

/** Próximo passo conforme o marco: alvará vira acerto; os demais, cobrança pré-preenchida. */
function nextStep(r: Row) {
  if (r.kind === "alvara") return { label: "Fazer o acerto", href: `/financeiro/acerto?processo=${r.caseId}${r.clientId ? `&cliente=${r.clientId}` : ""}` };
  const q = new URLSearchParams({ tipo: "receber", processo: r.caseId, descricao: `Honorários — ${r.kindLabel.toLowerCase()}`, ...(r.clientId ? { cliente: r.clientId } : {}), ...(r.value ? { valor: r.value.replace(".", ",") } : {}) });
  return { label: "Lançar cobrança", href: `/financeiro/lancamentos/novo?${q}` };
}

export default async function MoneyHuntPage() {
  const { ctx } = await requireTenant();
  if (!can(ctx, "finance:read")) return <AccessDenied />;
  const data = await moneyHunt(ctx);
  const canWrite = can(ctx, "finance:write");
  return (
    <div className="mx-auto max-w-7xl space-y-4">
      <PageHeader title="Dinheiro parado" description="Processos com alvará, acordo ou trânsito favorável nos últimos 12 meses e sem honorário lançado depois disso. A leitura é do texto dos andamentos e publicações: confira antes de cobrar." />
      <FinanceNav current="parado" />
      <p className="text-sm" data-testid="hunt-total">
        <strong>{data.rows.length}</strong> {data.rows.length === 1 ? "processo" : "processos"}
        {data.total !== "0.00" ? <> · <strong>{formatMoneyBR(data.total)}</strong> estimados</> : null}
        {data.withoutBase ? <span className="text-muted"> · {data.withoutBase} sem base para estimar valor</span> : null}
      </p>
      <Card>
        {data.rows.length ? (
          <ul className="divide-y divide-border">
            {data.rows.map((r) => {
              const step = nextStep(r);
              return (
                <li key={r.caseId} className="flex flex-wrap items-start justify-between gap-3 px-5 py-3 text-sm">
                  <div className="min-w-0 flex-1 space-y-1">
                    <p><Link className="text-primary-text hover:underline" href={`/processos/${r.caseId}`}>{r.caseLabel}</Link> · {r.client}</p>
                    <p><Badge tone={r.kind === "alvara" ? "success" : "info"}>{r.kindLabel}</Badge> {formatYmd(r.at)} · parado há {r.days} {r.days === 1 ? "dia" : "dias"}</p>
                    <p className="text-xs text-muted">“{r.excerpt}”</p>
                  </div>
                  <div className="text-right">
                    <p className="font-semibold tabular-nums">{r.value ? formatMoneyBR(r.value) : "—"}</p>
                    <p className="text-xs text-muted">{r.valueSource ?? (r.hasContract ? "contrato sem base de cálculo" : "sem contrato de êxito")}</p>
                  </div>
                  {canWrite ? (
                    <div className="flex flex-wrap items-start gap-2">
                      <Link href={step.href} className={bv({ size: "sm" })}>{step.label}</Link>
                      <HuntIgnoreButton caseId={r.caseId} kind={r.kind} />
                    </div>
                  ) : null}
                </li>
              );
            })}
          </ul>
        ) : <CardBody><p className="text-sm text-muted">Nada parado pelos andamentos e publicações deste período.</p></CardBody>}
      </Card>
      {data.ignored.length ? (
        <Card>
          <CardHeader title={`Ignorados (${data.ignored.length})`} />
          <ul className="divide-y divide-border">
            {data.ignored.map((r) => (
              <li key={r.caseId} className="flex flex-wrap items-center justify-between gap-2 px-5 py-2 text-sm">
                <span>{r.caseLabel} · {r.client} · {r.kindLabel} · <span className="text-muted">{r.ignoredNote}</span></span>
                {canWrite ? <HuntRestoreButton caseId={r.caseId} kind={r.kind} /> : null}
              </li>
            ))}
          </ul>
        </Card>
      ) : null}
    </div>
  );
}
