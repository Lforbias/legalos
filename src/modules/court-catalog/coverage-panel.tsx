import Link from "next/link";
import { ShieldAlert, ShieldCheck } from "lucide-react";
import { Alert } from "@/components/ui/alert";
import { Card, CardBody, CardHeader } from "@/components/ui/card";
import { formatDateTime } from "@/lib/dates/format";
import type { CaseCoverage, CoverageOverview } from "@/server/services/court-linkage.service";
import { plural } from "@/lib/format/plural";

function CaseList({ items, timezone }: { items: CaseCoverage[]; timezone: string }) {
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-xs">
        <thead className="text-left text-muted"><tr><th className="py-1 pr-3 font-medium">Processo</th><th className="py-1 pr-3 font-medium">Última notícia</th><th className="py-1 font-medium">Por quê</th></tr></thead>
        <tbody>
          {items.map((c) => (
            <tr key={c.caseId} className="border-t border-border align-top">
              <td className="py-1.5 pr-3"><Link className="font-mono text-primary-text hover:underline" href={`/processos/${c.caseId}`}>{c.number}</Link><div className="text-muted">{c.title}</div></td>
              <td className="py-1.5 pr-3 whitespace-nowrap">{c.lastNewsAt ? formatDateTime(c.lastNewsAt, timezone) : "nunca"}</td>
              <td className="py-1.5">{c.reason}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** "Dos meus processos, quantos estão sendo vigiados?" — topo de Fontes e conexões. */
export function CoveragePanel({ data, timezone }: { data: CoverageOverview; timezone: string }) {
  const all = data.total > 0 && data.covered === data.total;
  return (
    <Card className="mb-6" data-testid="coverage-panel">
      <CardHeader title="Cobertura dos processos" description="Cada processo monitorado precisa de pelo menos uma fonte viva: o robô do tribunal (atualizado na última semana) ou o monitoramento do Diário (DJEN) rodando." />
      <CardBody className="space-y-4 text-sm">
        <div className="flex flex-wrap items-center gap-3">
          {all ? <ShieldCheck className="h-8 w-8 text-success" aria-hidden /> : <ShieldAlert className="h-8 w-8 text-warning" aria-hidden />}
          <div>
            <div className="text-2xl font-semibold">{data.covered} de {data.total}</div>
            <div className="text-xs text-muted">processos monitorados com fonte ativa</div>
          </div>
          <div className="ml-auto text-xs text-muted">Diário (DJEN): {data.djenMonitors ? (data.djenStalled.length ? "monitoramento sem rodar há mais de 36 h" : data.djenPending.length ? "aguardando primeira busca" : `${data.djenMonitors} ${plural(data.djenMonitors, "monitoramento", "monitoramentos")} rodando`) : "nenhum monitoramento cadastrado"}</div>
        </div>
        {!data.djenMonitors ? <Alert tone="warning">Cadastre a OAB de cada advogado em <Link className="underline" href="/integracoes">DJEN — monitoramento de publicações</Link>: é a rede de segurança que cobre todos os tribunais, mesmo os sem robô.</Alert> : null}
        {data.uncovered.length ? (
          <details open>
            <summary className="cursor-pointer font-medium text-danger">{data.total - data.covered} {plural(data.total - data.covered, "processo descoberto", "processos descobertos")}</summary>
            <div className="mt-2"><CaseList items={data.uncovered} timezone={timezone} /></div>
          </details>
        ) : null}
        {data.stale.length ? (
          <details>
            <summary className="cursor-pointer font-medium text-warning">{data.stale.length} {plural(data.stale.length, "processo", "processos")} sem notícia há mais de 90 dias</summary>
            <div className="mt-2"><CaseList items={data.stale} timezone={timezone} /></div>
          </details>
        ) : null}
      </CardBody>
    </Card>
  );
}

/** Linha "o que vigia este processo", na tela do processo. */
export function CaseCoverageLine({ data }: { data: CaseCoverage }) {
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs" data-testid="case-coverage">
      <span className={`font-medium ${data.covered ? "text-success" : "text-danger"}`}>{data.covered ? "Vigiado" : "Descoberto"}:</span>
      {data.sources.map((s) => (
        <span key={s.key} title={s.detail} className={s.ok ? "text-success" : "text-muted"}>{s.label} {s.ok ? "✓" : "✗"}</span>
      ))}
      {data.reason ? <span className="text-muted">— {data.reason}</span> : null}
    </div>
  );
}
