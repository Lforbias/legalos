import Link from "next/link";
import { AlertTriangle, ArrowRight, CheckCircle2, Newspaper, Plug, ShieldCheck } from "lucide-react";
import { formatDateTime } from "@/lib/dates/format";
import type { CaseCoverage, CoverageOverview, LinkageOverview } from "@/server/services/court-linkage.service";

const BASE = "/escritorio/juridico/fontes";

export function sourcesNumbers(linkage: LinkageOverview) {
  const problems = linkage.courts.filter((c) => c.diagnosis.tone === "error" || c.diagnosis.tone === "warning");
  const accesses = linkage.courts.flatMap((c) => c.accesses);
  return {
    problems,
    accessesOn: accesses.filter((a) => a.enabled).length,
    accessesOk: accesses.filter((a) => a.enabled && a.status === "CONNECTED").length,
  };
}

function Tile({ href, icon: Icon, tone, value, label, hint }: { href: string; icon: typeof Plug; tone: "ok" | "warn" | "bad" | "neutral"; value: string; label: string; hint: string }) {
  const color = tone === "ok" ? "text-success" : tone === "warn" ? "text-warning" : tone === "bad" ? "text-danger" : "text-muted";
  return (
    <Link href={href} className="group rounded-xl border border-border bg-surface px-4 py-3 transition-colors hover:border-primary/40 hover:bg-surface-2">
      <div className="flex items-center gap-2 text-xs text-muted"><Icon className={`h-4 w-4 ${color}`} aria-hidden />{label}</div>
      <div className={`mt-1 text-2xl font-semibold ${tone === "ok" || tone === "neutral" ? "" : color}`}>{value}</div>
      <div className="text-xs text-muted">{hint}</div>
    </Link>
  );
}

/** Placar sempre visível no topo: quatro números que respondem "está tudo funcionando?". */
export function SourcesScoreboard({ linkage, coverage }: { linkage: LinkageOverview; coverage: CoverageOverview }) {
  const n = sourcesNumbers(linkage);
  const allCovered = coverage.total > 0 && coverage.covered === coverage.total;
  return (
    <div className="mb-6 grid grid-cols-2 gap-3 lg:grid-cols-4" data-testid="sources-scoreboard">
      <Tile href={`${BASE}?aba=geral`} icon={ShieldCheck} tone={allCovered ? "ok" : "warn"} value={`${coverage.covered} de ${coverage.total}`} label="Processos vigiados" hint={allCovered ? "todos com fonte ativa" : `${coverage.total - coverage.covered} sem fonte ativa`} />
      <Tile href={`${BASE}?aba=tribunais`} icon={AlertTriangle} tone={n.problems.some((c) => c.diagnosis.tone === "error") ? "bad" : n.problems.length ? "warn" : "ok"} value={String(n.problems.length)} label="Tribunais com pendência" hint={n.problems.length ? n.problems.slice(0, 3).map((c) => c.court).join(", ") : "nenhuma pendência"} />
      <Tile href={`${BASE}?aba=acessos`} icon={Plug} tone={n.accessesOn && n.accessesOk === n.accessesOn ? "ok" : n.accessesOn ? "warn" : "neutral"} value={`${n.accessesOk} de ${n.accessesOn}`} label="Acessos com login ok" hint={n.accessesOn ? "certificado e autenticador" : "nenhum tribunal ligado"} />
      <Tile href="/integracoes" icon={Newspaper} tone={coverage.djenMonitors ? (coverage.djenHealthy ? "ok" : "bad") : "warn"} value={coverage.djenMonitors ? (coverage.djenHealthy ? "Rodando" : "Parado") : "Sem OAB"} label="Diário (DJEN)" hint={coverage.djenMonitors ? `${coverage.djenMonitors} monitoramento(s)` : "cadastre a OAB"} />
    </div>
  );
}

function CaseTable({ items, timezone }: { items: CaseCoverage[]; timezone: string }) {
  return (
    <div className="overflow-x-auto rounded-lg border border-border">
      <table className="w-full text-xs">
        <thead className="bg-surface-2 text-left text-muted"><tr><th className="px-3 py-2 font-medium">Processo</th><th className="px-3 py-2 font-medium">Última notícia</th><th className="px-3 py-2 font-medium">Motivo</th></tr></thead>
        <tbody>
          {items.map((c) => (
            <tr key={c.caseId} className="border-t border-border align-top">
              <td className="px-3 py-2"><Link className="font-mono text-primary-text hover:underline" href={`/processos/${c.caseId}`}>{c.number}</Link><div className="text-muted">{c.title}</div></td>
              <td className="whitespace-nowrap px-3 py-2">{c.lastNewsAt ? formatDateTime(c.lastNewsAt, timezone) : "nunca"}</td>
              <td className="px-3 py-2">{c.reason}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

type Todo = { tone: "bad" | "warn"; title: string; detail: string; href: string; cta: string };

/** Aba "Visão geral": só o que precisa de ação, em ordem de gravidade. */
export function SourcesAttention({ linkage, coverage, timezone }: { linkage: LinkageOverview; coverage: CoverageOverview; timezone: string }) {
  const todos: Todo[] = [];
  if (linkage.workerStalled) todos.push({ tone: "bad", title: "O robô do servidor parou", detail: "Há trabalho na fila há mais de 15 minutos. Nenhum tribunal é atualizado até ele voltar.", href: `${BASE}?aba=tribunais`, cta: "Ver tribunais" });
  if (!coverage.djenMonitors) todos.push({ tone: "warn", title: "Diário (DJEN) sem monitoramento", detail: "Cadastre a OAB de cada advogado: é a rede de segurança que cobre todos os tribunais.", href: "/integracoes", cta: "Cadastrar OAB" });
  else if (!coverage.djenHealthy) todos.push({ tone: "bad", title: "Diário (DJEN) sem rodar há mais de 36 h", detail: "As publicações podem não estar chegando.", href: "/integracoes", cta: "Ver DJEN" });
  for (const c of linkage.courts.filter((x) => x.diagnosis.tone === "error")) todos.push({ tone: "bad", title: `${c.court}: ${c.diagnosis.title}`, detail: c.diagnosis.detail, href: `${BASE}?aba=tribunais#${c.court}`, cta: "Ver detalhes" });
  for (const c of linkage.courts.filter((x) => x.diagnosis.tone === "warning")) todos.push({ tone: "warn", title: `${c.court}: ${c.diagnosis.title}`, detail: c.diagnosis.detail, href: /não ligado|desligado/i.test(c.diagnosis.title) ? `${BASE}?aba=acessos` : `${BASE}?aba=tribunais#${c.court}`, cta: /não ligado|desligado/i.test(c.diagnosis.title) ? "Ligar acesso" : "Ver detalhes" });

  return (
    <div className="space-y-6" data-testid="sources-attention">
      <section>
        <h2 className="mb-3 text-base font-semibold">O que precisa de atenção</h2>
        {todos.length ? (
          <ul className="divide-y divide-border rounded-xl border border-border">
            {todos.map((t, i) => (
              <li key={i} className="flex flex-wrap items-start gap-3 px-4 py-3">
                <AlertTriangle className={`mt-0.5 h-4 w-4 shrink-0 ${t.tone === "bad" ? "text-danger" : "text-warning"}`} aria-hidden />
                <div className="min-w-0 flex-1"><p className="text-sm font-medium">{t.title}</p><p className="text-xs text-muted">{t.detail}</p></div>
                <Link href={t.href} className="inline-flex items-center gap-1 whitespace-nowrap text-xs font-medium text-primary-text hover:underline">{t.cta}<ArrowRight className="h-3 w-3" aria-hidden /></Link>
              </li>
            ))}
          </ul>
        ) : (
          <div className="flex items-center gap-2 rounded-xl border border-border px-4 py-3 text-sm"><CheckCircle2 className="h-4 w-4 text-success" aria-hidden />Tudo funcionando: nenhum tribunal com pendência.</div>
        )}
      </section>

      {coverage.uncovered.length ? (
        <details className="group">
          <summary className="cursor-pointer text-sm font-semibold">Processos sem fonte ativa <span className="ml-1 rounded-full bg-danger-bg px-2 text-xs text-danger">{coverage.uncovered.length}</span></summary>
          <p className="mb-2 mt-1 text-xs text-muted">Nem o robô do tribunal (na última semana) nem o Diário estão trazendo notícias destes processos.</p>
          <CaseTable items={coverage.uncovered} timezone={timezone} />
        </details>
      ) : null}
      {coverage.stale.length ? (
        <details>
          <summary className="cursor-pointer text-sm font-semibold">Sem notícia há mais de 90 dias <span className="ml-1 rounded-full bg-warning-bg px-2 text-xs text-warning">{coverage.stale.length}</span></summary>
          <p className="mb-2 mt-1 text-xs text-muted">Processo parado ou OAB monitorada errada: vale conferir.</p>
          <CaseTable items={coverage.stale} timezone={timezone} />
        </details>
      ) : null}
    </div>
  );
}
