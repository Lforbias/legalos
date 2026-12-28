import { listDocumentReviews } from "@/server/services/document-review.service";
import Link from "next/link";
import { AlertTriangle, ArrowUpRight, CheckSquare, Clock, FolderOpen, Hourglass, FileText, Calculator, Bot, Plus, Bell, Newspaper } from "lucide-react";
import { DEPARTMENTS } from "@/config/evolution-navigation";
import { DepartmentHeader } from "@/components/evolution/department-header";
import { StatCard } from "@/components/evolution/stat-card";
import { EmptyState } from "@/components/evolution/empty-state";
import { requireTenant } from "@/server/session";
import { can } from "@/server/context";
import { getIndicators } from "@/server/services/insights.service";
import { listCases } from "@/server/services/case.service";
import { DataError } from "@/components/evolution/data-error";
import { addDays, formatYmd, todayYmd } from "@/lib/dates/ymd";
import { listFirstThings } from "@/server/services/first-things.service";
import { FirstThingsList } from "@/modules/first-things/list";
import { cn } from "@/lib/utils";
import { alertCounts, availableAlertTabs } from "@/server/services/insights.service";
import type { Metadata } from "next";

type CaseListResult = Awaited<ReturnType<typeof listCases>>;

/** Link para a lista exata que compõe o número de um cartão (Agenda filtrada ou lista de processos). */
const agendaHref = (p: Record<string, string | undefined>) => `/agenda?${new URLSearchParams(Object.entries({ visao: "lista", status: "open", ...p }).filter((e): e is [string, string] => Boolean(e[1])))}`;
const casesHref = (p: Record<string, string | undefined>) => `/processos?${new URLSearchParams(Object.entries({ status: "ACTIVE", acervo: "todos", ...p }).filter((e): e is [string, string] => Boolean(e[1])))}`;

export const metadata: Metadata = { title: "Jurídico" };

export default async function JuridicoPage({ searchParams }: { searchParams: Promise<{ escopo?: string }> }) {
  const { ctx } = await requireTenant();
  const scope = (await searchParams).escopo === "escritorio" ? "escritorio" : "meus";
  const dept = DEPARTMENTS.juridico;
  const [ind, indErr] = await getIndicators(ctx).then((r) => [r, false] as const).catch(() => [null, true] as const);
  const reviews = can(ctx, "documents:read") ? await listDocumentReviews(ctx, undefined, true).then(items => ({ items, error: false })).catch(() => ({ items: [], error: true })) : null;
  const hasCases = can(ctx, "cases:read");
  const hasTasks = can(ctx, "tasks:read");
  const attentionTabs = availableAlertTabs(ctx).filter((tab) => tab.key !== "aniversarios");
  const [alerts, alertsErr] = attentionTabs.length
    ? await alertCounts(ctx).then((r) => [r, false] as const).catch(() => [null, true] as const)
    : [null, false] as const;
  const [cases, casesErr] = hasCases
    ? await listCases(ctx, { page: 1, status: "ACTIVE" }).then((r) => [r, false] as const).catch(() => [{ items: [] as CaseListResult["items"], total: 0 }, true] as const)
    : [{ items: [] as CaseListResult["items"], total: 0 }, false] as const;

  if (!hasCases && !hasTasks && !attentionTabs.length) {
    return (
      <>
        <DepartmentHeader icon={dept.icon} color={dept.color} title={dept.name} description={dept.summary} />
        <EmptyState icon={FolderOpen} title="Sem acesso ao Jurídico" description="Seu perfil não tem permissão para acessar processos. Solicite acesso ao administrador." />
      </>
    );
  }

  // o mesmo total do topo da Central de alertas (aniversários não são alerta)
  const alertTotal = attentionTabs.reduce((sum, { key }) => sum + (alerts?.[key] ?? 0), 0);
  const firstThings = await listFirstThings(ctx, { mine: scope === "meus" }).then((items) => ({ items, error: false })).catch(() => ({ items: null, error: true }));

  const nums = scope === "meus" ? ind?.mine : ind?.office;
  const today = ind?.today ?? "";
  const yesterday = today ? addDays(today, -1) : undefined;
  const in7 = today ? addDays(today, 7) : "";
  const who = scope === "meus" ? ctx.userId : undefined; // filtro "responsável" da Agenda e "membro" dos Processos
  const staleCases = scope === "escritorio" ? ind?.movement?.windows[0]?.without ?? null : null;
  const staleDays = ind?.movement?.windows[0]?.days ?? 7;

  return (
    <>
      <DepartmentHeader icon={dept.icon} color={dept.color} title={dept.name} description={dept.summary} />

      {(indErr || casesErr) && <DataError message="Não foi possível carregar alguns indicadores do Jurídico" />}
      <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
        <p className="text-sm text-muted">{scope === "meus" ? "Números do que está com você. Clique em um cartão para ver a lista exata." : "Números do escritório inteiro (conforme seu perfil). Clique em um cartão para ver a lista exata."}</p>
        <nav aria-label="Escopo dos números" className="inline-flex rounded-lg border border-border bg-surface p-1 text-sm">
          {([["meus", "Meus"], ["escritorio", "Escritório"]] as const).map(([k, label]) => (
            <Link key={k} href={k === "meus" ? "/escritorio/juridico" : "/escritorio/juridico?escopo=escritorio"} aria-current={scope === k ? "page" : undefined} className={cn("rounded-md px-3 py-1.5 transition-colors", scope === k ? "bg-surface-3 font-medium text-fg" : "text-muted hover:text-fg")}>{label}</Link>
          ))}
        </nav>
      </div>
      <div className="flex flex-wrap gap-4 *:min-w-0 *:flex-[1_1_17rem]" data-testid="juridico-cards">
        {nums?.tasksOpen != null && <StatCard icon={CheckSquare} label="Tarefas pendentes" value={nums.tasksOpen} color="#6366f1"
          href={agendaHref({ periodo: "todos", tipos: "TASK", responsavel: who })}
          detail={nums.tasksOverdue ? `${nums.tasksOverdue} em atraso` : undefined}
          detailHref={agendaHref({ periodo: "todos", ate: yesterday, tipos: "TASK", responsavel: who })} />}
        {nums?.deadlinesOpen != null && <StatCard icon={Clock} label="Prazos abertos" value={nums.deadlinesOpen} color="#f59e0b"
          href={agendaHref({ periodo: "todos", tipos: "DEADLINE", responsavel: who })}
          detail={`${nums.deadlinesNext7 ?? 0} nos próximos 7 dias (${formatYmd(today)} a ${formatYmd(in7)})`}
          detailHref={agendaHref({ data: today, ate: in7, tipos: "DEADLINE", responsavel: who })} />}
        {nums?.deadlinesOverdue != null && <StatCard icon={AlertTriangle} label="Prazos vencidos" alert={nums.deadlinesOverdue > 0} value={nums.deadlinesOverdue} color="#ef4444"
          href={agendaHref({ periodo: "todos", ate: yesterday, tipos: "DEADLINE", responsavel: who })}
          detail={`vencidos até ${formatYmd(yesterday ?? today)}`} />}
        {hasCases && nums?.cases != null && <StatCard icon={FolderOpen} label="Processos ativos" value={casesErr ? "—" : nums.cases} color={dept.color}
          href={casesHref({ membro: who })} />}
        {hasCases && staleCases !== null && staleCases > 0 && <StatCard icon={FolderOpen} label="Processos parados" value={staleCases} detail={`sem movimentação há ${staleDays} dias`} color="#64748b"
          href={casesHref({ parados: String(staleDays) })} />}
        {nums?.notices != null && <StatCard icon={Newspaper} label="Publicações distribuídas" value={nums.notices} color="#8b5cf6" href={`/escritorio/juridico/publicacoes?status=distribuida${scope === "meus" ? "&atribuida=eu" : ""}`} />}
      </div>

      {(firstThings.items || firstThings.error || attentionTabs.length > 0) && <section className="mt-8 rounded-xl border border-border bg-surface p-4" aria-labelledby="juridico-first">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 id="juridico-first" className="text-base font-semibold">O que fazer primeiro</h2>
          {attentionTabs.length > 0 && <Link href="/alertas" className="text-sm text-primary-text hover:underline">{alertsErr ? "Ver todos os alertas" : `Ver todos os alertas (${alertTotal})`}</Link>}
        </div>
        {firstThings.error ? <DataError message="Não foi possível carregar o que fazer primeiro" /> : null}
        {firstThings.items ? <FirstThingsList items={firstThings.items} today={todayYmd(ctx.timezone)} empty={scope === "meus" ? "Nada seu vencido ou para os próximos dias." : "Nenhum prazo do escritório ou tarefa sua vencida ou para os próximos dias."} /> : null}
      </section>}

      {hasCases && <section className="mt-8">
        <div className="mb-3 flex flex-wrap items-end justify-between gap-3">
          <div>
            <h2 className="text-base font-semibold">Processos ativos recentes</h2>
            <p className="mt-1 text-sm text-muted">Atualizados recentemente, respeitando o sigilo e a carteira visível para seu perfil.</p>
          </div>
          <div className="flex items-center gap-2">
            <Link href="/processos" className="inline-flex h-9 items-center gap-2 rounded-lg border border-border px-3 text-sm transition hover:bg-surface-2">Ver carteira <ArrowUpRight className="h-4 w-4" aria-hidden /></Link>
            {can(ctx, "cases:write") && <Link href="/processos/novo" className="inline-flex h-9 items-center gap-2 rounded-lg bg-primary px-3 text-sm font-medium text-primary-fg transition hover:bg-primary-hover"><Plus className="h-4 w-4" aria-hidden />Novo caso</Link>}
          </div>
        </div>
        {casesErr ? null : cases.items.length > 0 ? (
          <div className="divide-y divide-border rounded-xl border border-border bg-surface">
            {cases.items.slice(0, 6).map((item) => {
              const clientNames = item.parties.map((party) => party.client?.name ?? party.name).filter(Boolean);
              return (
                <Link key={item.id} href={`/processos/${item.id}`} className="flex flex-wrap items-center justify-between gap-3 p-4 transition hover:bg-surface-2">
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-sm font-medium hover:text-primary">{item.title}</p>
                    <p className="mt-1 truncate text-xs text-muted">{item.number ?? item.legacyNumber ?? "Sem número"}{clientNames[0] ? ` · ${clientNames[0]}` : ""}{item.department?.name ? ` · ${item.department.name}` : item.area ? ` · ${item.area}` : ""}</p>
                  </div>
                  <div className="flex shrink-0 items-center gap-3 text-xs text-muted">
                    {item.responsible?.name && <span>{item.responsible.name}</span>}
                    <span>{item.updatedAt.toLocaleDateString("pt-BR", { timeZone: ctx.timezone, day: "2-digit", month: "2-digit", year: "numeric" })}</span>
                  </div>
                </Link>
              );
            })}
          </div>
        ) : <p className="rounded-xl border border-dashed border-border p-6 text-sm text-muted">Nenhum processo ativo visível nesta carteira.</p>}
        {casesErr && <p className="mt-3 text-sm text-muted">A lista de processos recentes não pôde ser carregada.</p>}
      </section>}

      {reviews && <section className="mt-8" aria-label="Fila de revisão jurídica">
        <h2 className="mb-3 text-base font-semibold">Produção jurídica · revisão de documentos</h2>
        {reviews.error ? <DataError message="Não foi possível carregar as revisões" /> : <>
          <p className="mb-3 text-sm text-muted">Até 100 revisões pendentes visíveis para seu perfil, da mais recente à mais antiga. Abra o documento para conferir a versão, aprovar ou solicitar ajustes.</p>
          <div className="divide-y divide-border rounded-xl border border-border bg-surface">
            {reviews.items.filter(r => r.status === "IN_REVIEW").map(r => <Link key={r.id} href={`/documentos/${r.documentId}`} className="flex justify-between gap-3 p-4 hover:bg-surface-2"><span>{r.document.name}</span><span className="text-sm text-muted">Versão {r.version} · Em revisão</span></Link>)}
            {!reviews.items.some(r => r.status === "IN_REVIEW") && <p className="p-4 text-sm text-muted">Nenhuma revisão pendente nesta lista.</p>}
          </div>
          <Link href="/documentos" className="mt-3 inline-block text-sm text-primary">Abrir documentos e solicitar revisão</Link>
        </>}
      </section>}

      <h2 className="mt-8 mb-4 text-base font-semibold">Estações de trabalho</h2>
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
        {hasCases && <Link href="/processos" className="group flex items-center gap-3 rounded-xl border border-border bg-surface p-4 transition-shadow hover:shadow-md">
          <FolderOpen className="h-5 w-5 text-muted" aria-hidden />
          <div>
            <p className="text-sm font-medium group-hover:text-primary">Processos</p>
            <p className="text-[12px] text-muted">Cadastro, partes, linha do tempo e carteira</p>
          </div>
        </Link>}
        {attentionTabs.length > 0 && <Link href="/alertas" className="group flex items-center gap-3 rounded-xl border border-border bg-surface p-4 transition-shadow hover:shadow-md"><Bell className="h-5 w-5 text-muted" aria-hidden /><div><p className="text-sm font-medium group-hover:text-primary">Central de alertas</p><p className="text-[12px] text-muted">Pendências jurídicas e operacionais</p></div></Link>}
        {hasCases && <Link href="/escritorio/juridico/publicacoes" className="group flex items-center gap-3 rounded-xl border border-border bg-surface p-4 transition-shadow hover:shadow-md"><Newspaper className="h-5 w-5 text-muted" aria-hidden /><div><p className="text-sm font-medium group-hover:text-primary">Publicações e movimentações</p><p className="text-[12px] text-muted">DJEN capturado e andamentos DataJud por processo</p></div></Link>}
        {can(ctx, "deadlines:read") && (
          <Link href="/prazos" className="group flex items-center gap-3 rounded-xl border border-border bg-surface p-4 transition-shadow hover:shadow-md">
            <Hourglass className="h-5 w-5 text-muted" aria-hidden />
            <div>
              <p className="text-sm font-medium group-hover:text-primary">Prazos</p>
              <p className="text-[12px] text-muted">Cadastro manual e calculadora auxiliar</p>
            </div>
          </Link>
        )}
        {can(ctx, "documents:read") && (
          <Link href="/documentos" className="group flex items-center gap-3 rounded-xl border border-border bg-surface p-4 transition-shadow hover:shadow-md">
            <FileText className="h-5 w-5 text-muted" aria-hidden />
            <div>
              <p className="text-sm font-medium group-hover:text-primary">Documentos</p>
              <p className="text-[12px] text-muted">Repositório com versões e modelos</p>
            </div>
          </Link>
        )}
        <Link href="/calculos" className="group flex items-center gap-3 rounded-xl border border-border bg-surface p-4 transition-shadow hover:shadow-md">
          <Calculator className="h-5 w-5 text-muted" aria-hidden />
          <div>
            <p className="text-sm font-medium group-hover:text-primary">Cálculos</p>
            <p className="text-[12px] text-muted">Atrasados JF, débitos TJSP, verbas trabalhistas</p>
          </div>
        </Link>
        {can(ctx, "ai:use") && (
          <Link href="/ia" className="group flex items-center gap-3 rounded-xl border border-border bg-surface p-4 transition-shadow hover:shadow-md">
            <Bot className="h-5 w-5 text-muted" aria-hidden />
            <div>
              <p className="text-sm font-medium group-hover:text-primary">IA do processo</p>
              <p className="text-[12px] text-muted">Perguntas sobre o processo com fontes citadas</p>
            </div>
          </Link>
        )}
      </div>
    </>
  );
}
