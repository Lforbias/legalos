import Link from "next/link";
import { Alert } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Card, CardBody, CardHeader } from "@/components/ui/card";
import { formatDateTime } from "@/lib/dates/format";
import { formatMoneyBR } from "@/lib/validation/money";
import type { feeForecast } from "@/server/services/fee-forecast.service";

type Data = Awaited<ReturnType<typeof feeForecast>>;
const money = (n: number | null) => (n === null ? "—" : formatMoneyBR(n.toFixed(2)));

export function FeeForecastPanel({ data, timezone }: { data: Data; timezone: string }) {
  return (
    <Card className="mb-6" data-testid="fee-forecast">
      <CardHeader title="Previsão pelos andamentos" description="Cada contrato de êxito ligado a um processo ganha uma chance de receber conforme o que aconteceu no tribunal. Estimativa sobre a base do contrato ou, sem ela, o valor da causa." />
      <CardBody className="space-y-4 text-sm">
        <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
          <div className="rounded-lg border border-border px-3 py-2"><div className="text-xl font-semibold text-success">{money(data.totals.thisMonth)}</div><div className="text-xs text-muted">com alvará/valor liberado (este mês)</div></div>
          <div className="rounded-lg border border-border px-3 py-2"><div className="text-xl font-semibold">{money(data.totals.weighted)}</div><div className="text-xs text-muted">previsão ponderada pela chance</div></div>
          <div className="rounded-lg border border-border px-3 py-2"><div className="text-xl font-semibold text-muted">{money(data.totals.pipeline)}</div><div className="text-xs text-muted">total em carteira (sem as perdidas)</div></div>
        </div>
        {data.alerts.length ? (
          <Alert tone="warning">
            <strong>Alvará expedido e honorário ainda não cobrado:</strong>{" "}
            {data.alerts.map((a, i) => <span key={a.contractId}>{i ? "; " : ""}<Link className="underline" href={`/processos/${a.caseId}`}>{a.caseLabel}</Link> ({a.client}, {formatDateTime(a.at, timezone).slice(0, 10)}{a.fee ? `, ${money(a.fee)}` : ""})</span>)}. <Link className="underline" href="/financeiro/parado">Ver o dinheiro parado</Link> e fazer o acerto.
          </Alert>
        ) : null}
        {data.rows.length ? (
          <div className="overflow-x-auto">
            <table className="w-full text-xs">
              <thead className="text-left text-muted"><tr><th className="py-1 pr-3 font-medium">Processo / cliente</th><th className="py-1 pr-3 font-medium">Estágio</th><th className="py-1 pr-3 font-medium">Chance</th><th className="py-1 pr-3 font-medium">Honorário</th><th className="py-1 font-medium">Quando</th></tr></thead>
              <tbody>
                {data.rows.map((r) => (
                  <tr key={r.contractId} className="border-t border-border">
                    <td className="py-1.5 pr-3"><Link className="text-primary-text hover:underline" href={`/processos/${r.caseId}`}>{r.caseLabel}</Link><div className="text-muted">{r.client} · {r.title}</div></td>
                    <td className="py-1.5 pr-3"><Badge tone={r.stage === "alvara" ? "success" : r.stage === "sentenca_desfavoravel" ? "danger" : r.stage === "sem_marco" ? "neutral" : "info"}>{r.stageLabel}</Badge></td>
                    <td className="py-1.5 pr-3">{Math.round(r.probability * 100)}%</td>
                    <td className="py-1.5 pr-3">{money(r.fee)}{r.baseSource ? <div className="text-muted">sobre {r.baseSource}</div> : <div className="text-warning">sem base: preencha a base estimada</div>}</td>
                    <td className="py-1.5">{r.horizon}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : <p className="text-muted">Nenhum contrato de êxito ativo ligado a processo. Ligue o contrato ao processo para a previsão acompanhar os andamentos.</p>}
      </CardBody>
    </Card>
  );
}
