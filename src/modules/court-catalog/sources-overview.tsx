import Link from "next/link";
import { AlertTriangle, ArrowRight, CheckCircle2, Newspaper, Plug, ShieldCheck } from "lucide-react";
import { formatDateTime } from "@/lib/dates/format";
import type { CaseCoverage, CoverageOverview, LinkageOverview } from "@/server/services/court-linkage.service";
import { courtStatus, diaryState, type CourtEnv } from "./court-status";
import type { SetupStep } from "./setup-steps";
import { plural } from "@/lib/format/plural";

const BASE = "/escritorio/juridico/fontes";

export function sourcesNumbers(linkage: LinkageOverview, env: CourtEnv) {
  const problems = linkage.courts.map((c) => ({ court: c, status: courtStatus(c, env) })).filter((x) => x.status.group === "resolve");
  // o e-SAJ só testa o login: não entra na contagem de acessos
  const on = linkage.courts.flatMap((c) => c.accesses).filter((a) => a.enabled && a.system !== "esaj");
  const mine = on.filter((a) => a.mine);
  return {
    problems,
    mineOn: mine.length,
    mineOk: mine.filter((a) => a.status === "CONNECTED" || a.status === "SYNCING").length,
    others: on.length - mine.length,
  };
}

function Tile({ href, icon: Icon, tone, value, label, hint }: { href: string; icon: typeof Plug; tone: "ok" | "warn" | "bad" | "neutral"; value: string; label: string; hint: string }) {
  const color = tone === "ok" ? "text-success" : tone === "warn" ? "text-warning" : tone === "bad" ? "text-danger" : "text-muted";
  return (
    <Link href={href} className="group min-w-0 rounded-xl border border-border bg-surface px-4 py-3 transition-colors hover:border-primary/40 hover:bg-surface-2">
      <div className="flex items-center gap-2 text-xs text-muted"><Icon className={`h-4 w-4 shrink-0 ${color}`} aria-hidden />{label}</div>
      <div className={`mt-1 text-2xl font-semibold ${tone === "ok" || tone === "neutral" ? "" : color}`}>{value}</div>
      <div className="break-words text-xs text-muted">{hint}</div>
    </Link>
  );
}

/** Placar da aba "Início". */
export function SourcesScoreboard({ linkage, coverage, env }: { linkage: LinkageOverview; coverage: CoverageOverview; env: CourtEnv }) {
  const n = sourcesNumbers(linkage, env);
  const none = coverage.total === 0;
  const allCovered = !none && coverage.covered === coverage.total;
  const diary = diaryState(coverage);
  return (
    <div className="grid grid-cols-2 gap-3 lg:grid-cols-4" data-testid="sources-scoreboard">
      <Tile href={`${BASE}?aba=geral`} icon={ShieldCheck} tone={none ? "neutral" : allCovered ? "ok" : "warn"} value={none ? "—" : `${coverage.covered} de ${coverage.total}`} label="Processos acompanhados" hint={none ? "nenhum processo com número" : allCovered ? "todos com fonte ativa" : `${coverage.uncoveredTotal} sem fonte ativa`} />
      <Tile href={`${BASE}?aba=tribunais`} icon={AlertTriangle} tone={n.problems.some((c) => c.status.tone === "danger") ? "bad" : n.problems.length ? "warn" : "neutral"} value={String(n.problems.length)} label="Tribunais para resolver" hint={n.problems.length ? n.problems.slice(0, 3).map((c) => c.court.court).join(", ") : "nenhum"} />
      <Tile href={`${BASE}?aba=acessos`} icon={Plug} tone={!n.mineOn ? "neutral" : n.mineOk === n.mineOn ? "ok" : "warn"} value={`${n.mineOk} de ${n.mineOn}`} label="Meus acessos funcionando" hint={n.others ? `mais ${n.others} de outros usuários` : n.mineOn ? "certificado e autenticador" : "você não ligou nenhum tribunal"} />
      <Tile href="/integracoes" icon={Newspaper} tone={diary.tone} value={diary.value} label="Diário de Justiça" hint={diary.hint} />
    </div>
  );
}

/** Uma frase que responde "o que faço agora?". */
export function SituationBanner({ linkage, coverage, env, steps }: { linkage: LinkageOverview; coverage: CoverageOverview; env: CourtEnv; steps: SetupStep[] }) {
  const pending = steps.filter((s) => !s.done && !s.blocked).length;
  const problems = sourcesNumbers(linkage, env).problems.length;
  const [bad, text] = linkage.workerStalled ? [true, "Atenção: a busca automática está parada. Avise o suporte."]
    : coverage.uncoveredTotal ? [true, `Atenção: ${coverage.uncoveredTotal} ${plural(coverage.uncoveredTotal, "processo", "processos")} sem nenhuma fonte.`]
      : coverage.withoutNumberTotal ? [true, `Atenção: ${coverage.withoutNumberTotal} ${plural(coverage.withoutNumberTotal, "processo", "processos")} sem número válido.`]
      : pending ? [true, `${pending === 1 ? "Falta 1 passo" : `Faltam ${pending} passos`} para o LegalOS buscar seus processos.`]
        : !coverage.total ? [false, "Ainda não há processos com número. Cadastre um processo para começar."]
          : coverage.djenStalled.length ? [true, "Atenção: há monitoramento do Diário parado."]
            : coverage.djenPending.length ? [true, "O Diário está aguardando a primeira busca."]
            : problems ? [true, `Atenção: ${problems} ${plural(problems, "tribunal", "tribunais")} ${plural(problems, "precisa", "precisam")} de você.`]
              : [false, `Tudo certo: ${coverage.total} ${plural(coverage.total, "processo", "processos")} ${plural(coverage.total, "acompanhado", "acompanhados")}.`];
  const Icon = bad ? AlertTriangle : CheckCircle2;
  return (
    <p className="flex items-start gap-2 rounded-xl border border-border bg-surface px-4 py-3 text-base font-semibold" role="status" data-testid="sources-situation">
      <Icon className={`mt-1 h-4 w-4 shrink-0 ${bad ? "text-warning" : "text-success"}`} aria-hidden />{text}
    </p>
  );
}

/** Tabela no computador, cartões no celular. */
function CaseTable({ items, total, timezone }: { items: CaseCoverage[]; total: number; timezone: string }) {
  const news = (c: CaseCoverage) => (c.lastNewsAt ? formatDateTime(c.lastNewsAt, timezone) : "nunca");
  const id = (c: CaseCoverage) => (<><Link className="break-all font-mono text-primary-text hover:underline" href={`/processos/${c.caseId}`}>{c.number}</Link><div className="text-muted">{c.title}</div></>);
  return (
    <>
      <ul className="space-y-2 sm:hidden">
        {items.map((c) => <li key={c.caseId} className="space-y-1 rounded-lg border border-border p-3 text-xs">{id(c)}<p>Última notícia: {news(c)}</p><p>{c.reason}</p></li>)}
      </ul>
      <div className="hidden overflow-x-auto rounded-lg border border-border sm:block">
        <table className="w-full text-xs">
          <thead className="bg-surface-2 text-left text-muted"><tr><th className="px-3 py-2 font-medium">Processo</th><th className="px-3 py-2 font-medium">Última notícia</th><th className="px-3 py-2 font-medium">Motivo</th></tr></thead>
          <tbody>
            {items.map((c) => (
              <tr key={c.caseId} className="border-t border-border align-top">
                <td className="px-3 py-2">{id(c)}</td>
                <td className="whitespace-nowrap px-3 py-2">{news(c)}</td>
                <td className="px-3 py-2">{c.reason}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {total > items.length ? <p className="mt-1 text-xs text-muted">Mostrando {items.length} de {total}.</p> : null}
    </>
  );
}

type Todo = { tone: "bad" | "warn"; title: string; detail: string; href: string; cta: string };

/** "Precisa de atenção", em ordem de gravidade, e as listas de processos. */
export function SourcesAttention({ linkage, coverage, env, timezone }: { linkage: LinkageOverview; coverage: CoverageOverview; env: CourtEnv; timezone: string }) {
  const todos: Todo[] = [];
  if (linkage.workerStalled) todos.push({ tone: "bad", title: "A busca automática está parada", detail: "Há trabalho na fila há mais de 15 minutos. Avise o suporte.", href: `${BASE}?aba=tribunais`, cta: "Ver tribunais" });
  if (!coverage.djenMonitors) todos.push({ tone: "warn", title: "Diário de Justiça sem monitoramento", detail: "Cadastre a OAB de cada advogado: é a rede de segurança que cobre todos os tribunais.", href: "/integracoes", cta: "Cadastrar OAB" });
  else if (coverage.djenStalled.length) todos.push({ tone: "bad", title: "Diário de Justiça sem rodar há mais de 36 h", detail: `Parado: ${coverage.djenStalled.join(", ")}. As publicações podem não estar chegando.`, href: "/integracoes", cta: "Ver Diário" });
  if (coverage.djenPending.length) todos.push({ tone: "warn", title: "Diário de Justiça aguardando primeira busca", detail: `Ainda não rodou: ${coverage.djenPending.join(", ")}. Até lá, ele não cobre processos.`, href: "/integracoes", cta: "Ver Diário" });
  if (coverage.withoutNumberTotal) todos.push({ tone: "warn", title: `${coverage.withoutNumberTotal} ${plural(coverage.withoutNumberTotal, "processo", "processos")} sem número válido`, detail: `Sem o número correto o tribunal não é consultado: ${coverage.withoutNumber.slice(0, 5).map((c) => c.title).join("; ")}${coverage.withoutNumberTotal > 5 ? "…" : ""}`, href: "/processos", cta: "Ver processos" });
  const { problems } = sourcesNumbers(linkage, env);
  for (const { court, status } of problems.sort((a, b) => Number(b.status.tone === "danger") - Number(a.status.tone === "danger"))) {
    todos.push({ tone: status.tone === "danger" ? "bad" : "warn", title: `${court.court}: ${status.badge}`, detail: status.text, href: `${BASE}?aba=tribunais#${court.court}`, cta: "Resolver" });
  }

  return (
    <div className="space-y-6" data-testid="sources-attention">
      {todos.length || coverage.total ? (
        <section>
          <h2 className="mb-3 text-base font-semibold">Precisa de atenção</h2>
          {todos.length ? (
            <ul className="divide-y divide-border rounded-xl border border-border">
              {todos.map((t, i) => (
                <li key={i} className="flex flex-wrap items-start gap-3 px-4 py-3">
                  <AlertTriangle className={`mt-0.5 h-4 w-4 shrink-0 ${t.tone === "bad" ? "text-danger" : "text-warning"}`} aria-hidden />
                  <div className="min-w-0 flex-1"><p className="text-sm font-medium">{t.title}</p><p className="break-words text-xs text-muted">{t.detail}</p></div>
                  <Link href={t.href} className="inline-flex items-center gap-1 whitespace-nowrap text-xs font-medium text-primary-text hover:underline">{t.cta}<ArrowRight className="h-3 w-3" aria-hidden /></Link>
                </li>
              ))}
            </ul>
          ) : (
            <div className="flex items-center gap-2 rounded-xl border border-border px-4 py-3 text-sm"><CheckCircle2 className="h-4 w-4 text-success" aria-hidden />Nenhuma pendência nos tribunais nem no Diário.</div>
          )}
        </section>
      ) : null}

      {coverage.uncovered.length ? (
        <details className="group">
          <summary className="cursor-pointer text-sm font-semibold">Processos sem fonte ativa <span className="ml-1 rounded-full bg-danger-bg px-2 text-xs text-danger">{coverage.uncoveredTotal}</span></summary>
          <p className="mb-2 mt-1 text-xs text-muted">Nem o robô do tribunal (na última semana) nem o Diário estão trazendo notícias destes processos.</p>
          <CaseTable items={coverage.uncovered} total={coverage.uncoveredTotal} timezone={timezone} />
        </details>
      ) : null}
      {coverage.stale.length ? (
        <details>
          <summary className="cursor-pointer text-sm font-semibold">Sem notícia há mais de 90 dias <span className="ml-1 rounded-full bg-warning-bg px-2 text-xs text-warning">{coverage.staleTotal}</span></summary>
          <p className="mb-2 mt-1 text-xs text-muted">Processo parado ou OAB monitorada errada: vale conferir.</p>
          <CaseTable items={coverage.stale} total={coverage.staleTotal} timezone={timezone} />
        </details>
      ) : null}
    </div>
  );
}
