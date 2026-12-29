import type { Metadata } from "next";
import Link from "next/link";
import { PageHeader } from "@/components/layout/page-header";
import { Badge } from "@/components/ui/badge";
import { Card, CardBody, CardHeader } from "@/components/ui/card";
import { formatYmd, todayYmd } from "@/lib/dates/ymd";
import { monthRange } from "@/lib/finance/account-cashflow";
import { shiftMonth } from "@/lib/finance/cashflow-filters";
import { formatMoneyBR } from "@/lib/validation/money";
import { myFinance } from "@/server/services/collaborator.service";
import { requireTenant } from "@/server/session";

export const metadata: Metadata = { title: "Meu financeiro" };

const MONTHS = ["janeiro", "fevereiro", "março", "abril", "maio", "junho", "julho", "agosto", "setembro", "outubro", "novembro", "dezembro"];
const label = (m: string) => `${MONTHS[Number(m.slice(5, 7)) - 1]} de ${m.slice(0, 4)}`;
const money = (v: string) => (v.startsWith("-") ? `−${formatMoneyBR(v.slice(1))}` : formatMoneyBR(v));
type Row = Awaited<ReturnType<typeof myFinance>>["rows"][number];

function List({ rows, today }: { rows: Row[]; today: string }) {
  return (
    <ul className="divide-y divide-border">
      {rows.map((r) => {
        const done = r.status === "PAID";
        const late = !done && r.dueDate < today;
        const state = done ? (r.incoming ? "Recebido" : "Pago") : late ? "Atrasado" : r.status === "PARTIAL" ? "Parcial" : "Previsto";
        return (
          <li key={r.id} className="flex flex-wrap items-center justify-between gap-2 px-4 py-3 text-sm">
            <div className="min-w-0">
              <p className="break-words font-medium">{r.description}</p>
              <p className="text-xs text-muted">{formatYmd(r.dueDate)} · {r.incoming ? "Para você" : "Você paga"}{r.status === "PARTIAL" ? ` · já pago ${money(r.paid)}` : ""}</p>
            </div>
            <div className="flex items-center gap-3">
              <Badge tone={done ? "success" : late ? "danger" : "neutral"}>{state}</Badge>
              <span className={`tabular-nums font-semibold ${r.incoming ? "" : "text-danger"}`}>{r.incoming ? "" : "−"}{money(r.amount)}</span>
            </div>
          </li>
        );
      })}
    </ul>
  );
}

export default async function MyFinancePage({ searchParams }: { searchParams: Promise<{ mes?: string }> }) {
  const { ctx } = await requireTenant();
  const sp = await searchParams;
  const today = todayYmd(ctx.timezone);
  const month = monthRange(sp.mes ?? "") ? sp.mes! : today.slice(0, 7);
  const data = await myFinance(ctx, month);
  return (
    <div className="mx-auto max-w-3xl space-y-4">
      <PageHeader title="Meu financeiro" description="Só o que está lançado no seu nome: salário, comissões, reembolsos." />
      <nav aria-label="Mês" className="flex items-center justify-between text-sm">
        <Link className="text-primary-text hover:underline" href={`/meu-financeiro?mes=${shiftMonth(month, -1)}`}>← Mês anterior</Link>
        <strong>{label(month)}</strong>
        <Link className="text-primary-text hover:underline" href={`/meu-financeiro?mes=${shiftMonth(month, 1)}`}>Próximo mês →</Link>
      </nav>
      <div className="grid gap-3 sm:grid-cols-3">
        {[["Previsto no mês", data.expected], ["Já recebido", data.settled], ["Falta receber", data.pending]].map(([t, v]) => (
          <Card key={t}><CardBody><p className="text-xs text-muted">{t}</p><p className="mt-1 text-xl font-semibold tabular-nums">{money(v!)}</p></CardBody></Card>
        ))}
      </div>
      <Card>
        <CardHeader title="Lançamentos do mês" />
        {data.rows.length ? <List rows={data.rows} today={today} /> : <CardBody><p className="text-sm text-muted">Nada lançado no seu nome neste mês.</p></CardBody>}
      </Card>
      {data.overdue.length ? (
        <Card><CardHeader title="Ainda em aberto de meses anteriores" /><List rows={data.overdue} today={today} /></Card>
      ) : null}
      <Card>
        <CardHeader title="Sua projeção" description="Próximos 6 meses, contando o que já foi lançado." />
        <ul className="divide-y divide-border">
          {data.projection.map((p) => (
            <li key={p.month} className="flex justify-between px-4 py-2 text-sm"><Link className="hover:underline" href={`/meu-financeiro?mes=${p.month}`}>{label(p.month)}</Link><span className="tabular-nums">{money(p.total)}</span></li>
          ))}
        </ul>
      </Card>
    </div>
  );
}
