import type { Metadata } from "next";
import Link from "next/link";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { AccessDenied } from "@/components/layout/access-denied";
import { PageActionsMenu } from "@/components/layout/page-actions-menu";
import { PageHeader } from "@/components/layout/page-header";
import { Pagination } from "@/components/ui/pagination";
import { QuickCompleteProvider } from "@/modules/agenda/quick-complete";
import { FilterPanel } from "@/components/layout/filter-panel";
import { Alert } from "@/components/ui/alert";
import { buttonVariants } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Field, Input, Select } from "@/components/ui/form";
import { EventDialogProvider } from "@/modules/agenda/event-dialog";
import { PendingHearings } from "@/modules/agenda/pending-hearings";
import { activityTypes } from "@/modules/agenda/activity-types";
import { NewActivityDialog } from "@/modules/agenda/new-activity-dialog";
import { listTaskLabels } from "@/server/services/task-extras.service";
import { AgendaRow, AgendaSummary, MonthChip, WeekItem } from "@/modules/agenda/calendar";
import { addDays, diffDays, formatYmd, isYmd, todayYmd, weekday } from "@/lib/dates/ymd";
import { cn } from "@/lib/utils";
import { can } from "@/server/context";
import { ACTIVITY_STATUS_FILTERS, ACTIVITY_TYPES, activityFilterSchema, listActivities, type Activity, type ActivityFilter, type ActivityPage, type ActivityStatusFilter, type ActivityType } from "@/server/services/activity.service";
import { listCaseOptions } from "@/server/services/case.service";
import { listActiveMembers } from "@/server/services/members";
import { requireTenant } from "@/server/session";

export const metadata: Metadata = { title: "Agenda" };
const MONTHS = ["janeiro", "fevereiro", "março", "abril", "maio", "junho", "julho", "agosto", "setembro", "outubro", "novembro", "dezembro"];
const WEEK = ["dom", "seg", "ter", "qua", "qui", "sex", "sáb"];
const WEEK_LONG = ["domingo", "segunda-feira", "terça-feira", "quarta-feira", "quinta-feira", "sexta-feira", "sábado"];
/** Quantas atividades cabem num dia da grade do mês antes do "+N mais". */
const MONTH_CELL_MAX = 3;
/** Itens por página em cada seção das visões Lista e Dia. */
const PAGE_SIZE = 100;
/** Grade de mês/semana: carrega o período inteiro. */
const GRID_MAX = 5000;
const VIEWS = [{ value: "dia", label: "Dia" }, { value: "semana", label: "Semana" }, { value: "mes", label: "Mês" }, { value: "lista", label: "Lista" }] as const;
const TYPE_LABEL: Record<ActivityType, string> = { TASK: "Tarefas", DEADLINE: "Prazos", HEARING: "Audiências", EVENT: "Eventos" };
const STATUS_LABEL: Record<ActivityStatusFilter, string> = { open: "A concluir", done: "Concluídas", canceled: "Canceladas", all: "Todas" };
const LATE_DAYS = [7, 30, 90] as const;
type SearchParams = { mes?: string; data?: string; ate?: string; periodo?: string; visao?: string; tipos?: string | string[]; status?: string; tipo?: string; responsavel?: string; closed?: string; pagina?: string; atrasados?: string; atraso?: string; semdata?: string; filtro?: string };

export default async function AgendaPage({ searchParams }: { searchParams: Promise<SearchParams> }) {
  const { ctx } = await requireTenant();
  if (!can(ctx, "deadlines:read") && !can(ctx, "tasks:read")) return <AccessDenied />;
  const sp = await searchParams;
  const today = todayYmd(ctx.timezone);
  const selected = sp.data && isYmd(sp.data) ? sp.data : /^\d{4}-(0[1-9]|1[0-2])$/.test(sp.mes ?? "") ? `${sp.mes}-01` : today;
  const view = VIEWS.some((v) => v.value === sp.visao) ? sp.visao! : "lista";
  const ym = selected.slice(0, 7);
  const first = `${ym}-01`;
  const from = view === "dia" ? selected : view === "semana" ? addDays(selected, -((weekday(selected) + 6) % 7)) : view === "mes" ? addDays(first, -weekday(first)) : selected;
  const monthDays = new Date(Date.UTC(Number(ym.slice(0, 4)), Number(ym.slice(5, 7)), 0)).getUTCDate();
  // mês: só as semanas que o mês ocupa (4 a 6 linhas), em vez de sempre 6
  const length = view === "dia" ? 1 : view === "semana" ? 7 : view === "mes" ? Math.ceil((weekday(first) + monthDays) / 7) * 7 : 31;
  // `periodo=todos` (links dos cartões): sem limite de data, opcionalmente até `ate` (ex.: só o que já venceu).
  const allDates = view === "lista" && sp.periodo === "todos";
  // No filtro da Lista, só "De" preenchido quer dizer aquele dia.
  const until = sp.ate && isYmd(sp.ate) ? sp.ate : sp.filtro && view === "lista" && sp.data && isYmd(sp.data) ? sp.data : null;
  const lateDays = LATE_DAYS.find((n) => String(n) === sp.atraso) ?? null;
  const to = allDates ? (until ?? undefined) : view === "lista" && until && until >= from ? until : addDays(from, length - 1);
  // Filtros: tipos marcados (vazio = todos; `tipo` e `closed` são os parâmetros antigos, ainda aceitos em links salvos).
  const rawTypes = (Array.isArray(sp.tipos) ? sp.tipos.join(",") : sp.tipos ?? "").split(",").filter((t): t is ActivityType => (ACTIVITY_TYPES as readonly string[]).includes(t));
  const legacyKind = sp.tipo === "EVENT" ? (["EVENT", "HEARING"] as ActivityType[]) : sp.tipo === "TASK" || sp.tipo === "DEADLINE" ? [sp.tipo as ActivityType] : [];
  const types = rawTypes.length ? rawTypes : legacyKind;
  const status: ActivityStatusFilter = (ACTIVITY_STATUS_FILTERS as readonly string[]).includes(sp.status ?? "") ? (sp.status as ActivityStatusFilter) : sp.closed === "1" ? "all" : "open";
  const grid = view === "mes" || view === "semana";
  // Lista dos "a concluir": atrasados e sem data são consultas e páginas próprias, para os antigos não esconderem os atuais.
  const splitLate = view === "lista" && status === "open";
  const showLate = splitLate && (allDates || !until);
  const showUndated = splitLate && !until;
  const base = { types: types.length ? types : undefined, status, assigneeId: sp.responsavel || undefined };
  const periodFrom = allDates && !splitLate ? undefined : from;
  const filters = activityFilterSchema.safeParse({ ...base, from: periodFrom, to });
  const periodFilter = filters.success ? filters.data : { from, to: to && to >= from ? to : addDays(from, length - 1) };
  const cutoff = from < today ? from : today;
  const beforeCutoff = addDays(cutoff, -1);
  const pageOf = (v?: string) => Math.min(10000, Math.max(1, Math.trunc(Number(v)) || 1));
  // Se a página pedida esvaziou (ex.: concluiu o último item dela), volta para a última que existe.
  const paged = async (filter: ActivityFilter, requested: number, extra: ActivityPage = {}) => {
    const size = grid ? GRID_MAX : PAGE_SIZE;
    let page = grid ? 1 : requested;
    let result = await listActivities(ctx, filter, { ...extra, take: size, offset: (page - 1) * size });
    const pages = Math.max(1, Math.ceil(result.total / size));
    if (page > pages) {
      page = pages;
      result = await listActivities(ctx, filter, { ...extra, take: size, offset: (page - 1) * size });
    }
    return { ...result, page, pages };
  };
  const empty = { items: [] as Activity[], total: 0, truncated: false, counts: { TASK: 0, DEADLINE: 0, HEARING: 0, EVENT: 0 }, overdue: 0, page: 1, pages: 1 };
  const emptyPeriod = Boolean(periodFilter.from && periodFilter.to && periodFilter.from > periodFilter.to);
  const [data, late, undated, members] = await Promise.all([
    emptyPeriod || (to && periodFrom && to < periodFrom) ? empty : paged(periodFilter, pageOf(sp.pagina), { desc: allDates && !splitLate }),
    showLate ? paged({ ...base, from: lateDays ? addDays(today, -lateDays) : undefined, to: until && until < beforeCutoff ? until : beforeCutoff }, pageOf(sp.atrasados), { desc: true }) : empty,
    showUndated ? paged(base, pageOf(sp.semdata), { undated: true }) : empty,
    listActiveMembers(ctx),
  ]);
  const sections = [data, late, undated];
  const counts = { TASK: 0, DEADLINE: 0, HEARING: 0, EVENT: 0 };
  for (const s of sections) for (const k of Object.keys(counts) as (keyof typeof counts)[]) counts[k] += s.counts[k];
  const total = sections.reduce((n, s) => n + s.total, 0);
  const overdue = sections.reduce((n, s) => n + s.overdue, 0);
  const dayCount = to && view === "lista" ? Math.max(1, Math.min(366, diffDays(to, from) + 1)) : length;
  // "Todo o período": os dias exibidos são só os que têm atividade, na ordem em que vêm do banco.
  const days = allDates ? [...new Set(data.items.map((i) => i.date).filter((d): d is string => Boolean(d)))] : Array.from({ length: dayCount }, (_, i) => addDays(from, i));
  const byDay = new Map<string, Activity[]>();
  for (const item of data.items) if (item.date) byDay.set(item.date, [...(byDay.get(item.date) ?? []), item]);
  const lateItems = late.items;
  const undatedItems = view === "lista" ? [...data.items.filter((i) => !i.date), ...undated.items] : [];
  const pageParams = {
    data: selected, visao: view, tipos: types.join(",") || undefined, status: status !== "open" ? status : undefined, responsavel: sp.responsavel,
    periodo: allDates ? "todos" : undefined, ate: until ?? undefined, pagina: sp.pagina, atrasados: sp.atrasados, atraso: lateDays ? String(lateDays) : undefined, semdata: sp.semdata,
  };
  const pager = (result: { page: number; pages: number; total: number }, param: string, label: string) =>
    !grid && result.pages > 1 ? <Pagination basePath="/agenda" params={pageParams} param={param} label={label} page={result.page} pages={result.pages} total={result.total} pageSize={PAGE_SIZE} /> : null;
  // No dia: compromissos com hora primeiro (em ordem), depois os de dia todo, prazos e tarefas.
  const rank = (i: Activity) => (i.kind === "EVENT" ? (i.time ? 0 : 1) : i.kind === "DEADLINE" ? 2 : 3);
  for (const list of byDay.values()) list.sort((a, b) => rank(a) - rank(b) || (a.time ?? "").localeCompare(b.time ?? ""));
  // Lista (e mês/semana no celular): só os dias com atividade; no Dia, o próprio dia mesmo vazio.
  const listDays = days.filter((d) => view === "dia" || ((byDay.get(d)?.length ?? 0) > 0 && (view !== "mes" || d.startsWith(ym))));
  const shifted = (direction: number) => view === "mes"
    ? new Date(Date.UTC(Number(ym.slice(0, 4)), Number(ym.slice(5, 7)) - 1 + direction, 1)).toISOString().slice(0, 10)
    : addDays(selected, direction * (view === "dia" ? 1 : view === "semana" ? 7 : 31));
  const href = (date: string, nextView = view) => `/agenda?${new URLSearchParams({
    data: date, visao: nextView,
    ...(types.length ? { tipos: types.join(",") } : {}),
    ...(status !== "open" ? { status } : {}),
    ...(sp.responsavel ? { responsavel: sp.responsavel } : {}),
    ...(allDates ? { periodo: "todos" } : {}),
    // o "até" vale para o período escolhido; as setas levam para outro
    ...(until && date === selected ? { ate: until } : {}),
    ...(lateDays ? { atraso: String(lateDays) } : {}),
  })}`;
  // "Hoje" abre só o dia atual, mantendo tipos, status e responsável.
  const todayHref = `/agenda?${new URLSearchParams({
    data: today, visao: "dia",
    ...(types.length ? { tipos: types.join(",") } : {}),
    ...(status !== "open" ? { status } : {}),
    ...(sp.responsavel ? { responsavel: sp.responsavel } : {}),
  })}`;
  const lateHref = (days: number | null) => {
    const q = new URLSearchParams();
    for (const [k, v] of Object.entries({ ...pageParams, atraso: days ? String(days) : undefined, atrasados: "1" })) if (typeof v === "string" && v) q.set(k, v);
    return `/agenda?${q}`;
  };
  const periodTitle = view === "mes" ? `${MONTHS[Number(ym.slice(5, 7)) - 1]} de ${ym.slice(0, 4)}`
    : view === "dia" || to === from ? formatYmd(from) : `${formatYmd(from)} a ${formatYmd(to ?? addDays(from, length - 1))}`;
  const hasFilters = Boolean(types.length || sp.responsavel || status !== "open" || until);
  const clearHref = `/agenda?${new URLSearchParams(until ? { visao: view } : { data: selected, visao: view })}`;
  const newTypes = activityTypes(ctx);
  const caseOptions = newTypes.length && can(ctx, "cases:read") ? await listCaseOptions(ctx) : [];
  // exporta o que a tela mostra: mesmos filtros e período (na Lista dos "a concluir", inclui os atrasados)
  const exportParams = new URLSearchParams({
    ...(showLate && lateDays ? { de: addDays(today, -lateDays) } : periodFilter.from ? { de: periodFilter.from } : {}),
    ...(periodFilter.to ? { ate: periodFilter.to } : {}),
    ...(types.length ? { tipos: types.join(",") } : {}),
    ...(sp.responsavel ? { responsavel: sp.responsavel } : {}),
    status,
    ...(showLate && !lateDays ? { atrasados: "1" } : {}),
  }).toString();
  const actions = [
    { href: `/api/export/agenda?${exportParams}`, label: "Exportar Excel", download: true },
    { href: `/api/export/agenda?${exportParams}&formato=pdf`, label: "Exportar PDF", download: true },
    { href: "/gestao", label: "Quadro de gestão (Kanban)" },
    ...(can(ctx, "deadlines:read") ? [{ href: "/prazos", label: "Lista de prazos" }] : []),
  ];

  return (
    <QuickCompleteProvider>
    <EventDialogProvider>
    <div className="mx-auto max-w-7xl space-y-5">
      <PageHeader title="Agenda" description="Tarefas, prazos, audiências e eventos do escritório em um só lugar." actions={
        <>
          <PageActionsMenu items={actions} label="Mais ações da agenda" />
          {newTypes.length ? <NewActivityDialog plus types={newTypes} cases={caseOptions} date={selected} members={members.map((m) => ({ id: m.id, name: m.name }))} userId={ctx.userId} today={today} labels={newTypes.includes("tarefa") && can(ctx, "tasks:read") ? await listTaskLabels(ctx) : []} /> : null}
        </>
      } />

      <PendingHearings ctx={ctx} />

      <FilterPanel label="Filtros da agenda" activeCount={[types.length ? "t" : "", sp.responsavel, status !== "open" ? "s" : "", until].filter(Boolean).length}>
      <form method="get" className="grid items-end gap-4 sm:grid-cols-2 xl:grid-cols-[170px_1fr_1fr_1fr_auto]" role="search" aria-label="Filtrar agenda">
        <input type="hidden" name="visao" value={view} />
        <input type="hidden" name="filtro" value="1" />
        <div className="space-y-2">
          <Field label="De" htmlFor="ad"><Input id="ad" name="data" type="date" defaultValue={sp.data && isYmd(sp.data) ? sp.data : ""} /></Field>
          <Field label="Até" htmlFor="af" hint="Vazio: só o dia de “De”."><Input id="af" name="ate" type="date" defaultValue={until ?? ""} /></Field>
        </div>
        <fieldset>
          <legend className="mb-1.5 text-sm font-medium">Exibir</legend>
          <div className="grid grid-cols-2 gap-x-3 gap-y-1.5">
            {ACTIVITY_TYPES.map((t) => <label key={t} className="flex items-center gap-2 text-sm"><input type="checkbox" name="tipos" value={t} defaultChecked={!types.length || types.includes(t)} className="h-4 w-4 accent-primary" />{TYPE_LABEL[t]}</label>)}
          </div>
        </fieldset>
        <fieldset>
          <legend className="mb-1.5 text-sm font-medium">Status</legend>
          <div className="grid grid-cols-2 gap-x-3 gap-y-1.5">
            {ACTIVITY_STATUS_FILTERS.map((st) => <label key={st} className="flex items-center gap-2 text-sm"><input type="radio" name="status" value={st} defaultChecked={status === st} className="h-4 w-4 accent-primary" />{STATUS_LABEL[st]}</label>)}
          </div>
        </fieldset>
        <Field label="Responsável" htmlFor="ar"><Select id="ar" name="responsavel" defaultValue={sp.responsavel ?? ""}><option value="">Todos os responsáveis</option>{members.map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}</Select></Field>
        <button type="submit" className={buttonVariants({ variant: "secondary" })}>Aplicar filtros</button>
        {hasFilters ? <Link href={clearHref} className="text-xs text-muted underline underline-offset-4 sm:col-span-2 xl:col-span-full">Limpar filtros</Link> : null}
      </form>
      </FilterPanel>
      {!filters.success && !(to && periodFrom && to < periodFrom) ? <Alert tone="error">Filtro inválido; mostrando todos os tipos e responsáveis no período.</Alert> : null}

      <section aria-label="Calendário" className="space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div className="flex flex-wrap items-center gap-3">
            <div className="inline-flex items-center rounded-lg border border-border bg-surface p-0.5">
              <Link href={href(shifted(-1))} aria-label={view === "mes" ? "Mês anterior" : "Período anterior"} className="rounded-md p-2 text-muted transition-colors hover:bg-surface-2 hover:text-fg focus-visible:outline-2 focus-visible:outline-primary"><ChevronLeft className="h-4 w-4" aria-hidden /></Link>
              <Link href={href(shifted(1))} aria-label={view === "mes" ? "Próximo mês" : "Próximo período"} className="rounded-md p-2 text-muted transition-colors hover:bg-surface-2 hover:text-fg focus-visible:outline-2 focus-visible:outline-primary"><ChevronRight className="h-4 w-4" aria-hidden /></Link>
            </div>
            <h2 className="text-lg font-semibold tracking-tight first-letter:uppercase">{periodTitle}</h2>
            <Link href={todayHref} aria-current={view === "dia" && selected === today ? "date" : undefined} className={buttonVariants({ variant: "ghost" })}>Hoje</Link>
          </div>
          <nav aria-label="Visualização da agenda" className="inline-flex max-w-full flex-wrap rounded-lg border border-border bg-surface p-1">
            {VIEWS.map((v) => <Link key={v.value} href={href(selected, v.value)} aria-current={view === v.value ? "page" : undefined} className={cn("rounded-md px-3 py-1.5 text-sm transition-colors focus-visible:outline-2 focus-visible:outline-primary", view === v.value ? "bg-surface-3 font-medium text-fg" : "text-muted hover:text-fg")}>{v.label}</Link>)}
          </nav>
        </div>
        <AgendaSummary counts={counts} overdue={overdue} />
        {grid && data.truncated ? <p className="text-xs text-warning">Mostrando {data.items.length} de {data.total} atividades na grade. Use os filtros ou a visão Lista para ver todas.</p> : null}

        {view === "mes" ? (
          <div className="hidden overflow-hidden rounded-xl border border-border bg-surface md:block" data-testid="agenda-month">
            <div className="grid grid-cols-7 border-b border-border bg-surface-2">
              {WEEK.map((w) => <div key={w} className="px-2.5 py-2 text-[11px] font-medium uppercase tracking-wide text-muted">{w}</div>)}
            </div>
            <div className="grid auto-rows-[minmax(7.25rem,auto)] grid-cols-7">
              {days.map((day, idx) => {
                const items = byDay.get(day) ?? [];
                const shown = items.slice(0, items.length > MONTH_CELL_MAX ? MONTH_CELL_MAX - 1 : MONTH_CELL_MAX);
                const rest = items.length - shown.length;
                const isToday = day === today;
                const outside = !day.startsWith(ym);
                return (
                  <section key={day} aria-label={`${WEEK_LONG[weekday(day)]}, ${formatYmd(day)}: ${items.length} atividade(s)`} className={cn("min-w-0 border-border p-1.5", idx % 7 !== 6 && "border-r", idx < days.length - 7 && "border-b", outside && "bg-surface-2/50")}>
                    <Link href={href(day, "dia")} aria-label={`Abrir o dia ${formatYmd(day)}`} aria-current={isToday ? "date" : undefined} className={cn("mb-1 ml-0.5 inline-flex h-6 min-w-6 items-center justify-center rounded-full px-1.5 text-xs font-medium tabular-nums transition-colors", isToday ? "bg-primary text-primary-fg" : outside ? "text-muted hover:bg-surface-3" : "text-fg hover:bg-surface-3")}>
                      {Number(day.slice(8))}
                    </Link>
                    <div className="space-y-px">
                      {shown.map((i) => <MonthChip key={`${i.kind}:${i.id}`} item={i} today={today} />)}
                      {rest > 0 ? <Link href={href(day, "dia")} className="block rounded px-1.5 py-0.5 text-xs font-medium text-muted hover:bg-surface-3 hover:text-fg">+{rest} mais</Link> : null}
                    </div>
                  </section>
                );
              })}
            </div>
          </div>
        ) : null}

        {view === "semana" ? (
          <div className="hidden gap-2 md:grid md:grid-cols-7" data-testid="agenda-week">
            {days.map((day) => {
              const items = byDay.get(day) ?? [];
              const isToday = day === today;
              return (
                <section key={day} aria-label={`${WEEK_LONG[weekday(day)]}, ${formatYmd(day)}`} className={cn("flex min-h-64 min-w-0 flex-col rounded-xl border bg-surface", isToday ? "border-primary/50" : "border-border")}>
                  <Link href={href(day, "dia")} className="flex items-baseline justify-between gap-1 border-b border-border px-2.5 py-2 hover:bg-surface-2">
                    <span className="text-[11px] font-medium uppercase tracking-wide text-muted">{WEEK[weekday(day)]}</span>
                    <span className={cn("inline-flex h-6 min-w-6 items-center justify-center rounded-full px-1.5 text-sm font-semibold tabular-nums", isToday && "bg-primary text-primary-fg")} aria-current={isToday ? "date" : undefined}>{Number(day.slice(8))}</span>
                  </Link>
                  <div className="flex-1 space-y-1.5 p-1.5">
                    {items.map((i) => <WeekItem key={`${i.kind}:${i.id}`} item={i} today={today} />)}
                  </div>
                </section>
              );
            })}
          </div>
        ) : null}

        {lateItems.length || (lateDays && showLate) ? (
          <section aria-label="Atrasados" className="overflow-hidden rounded-xl border border-danger/40 bg-surface" data-testid="agenda-late">
            <details open={Boolean(sp.atrasados || lateDays)} className="group">
              <summary className="flex cursor-pointer list-none items-center gap-2 bg-danger-bg px-3 py-2 text-sm font-medium text-danger [&::-webkit-details-marker]:hidden">
                <ChevronRight className="h-4 w-4 transition-transform group-open:rotate-90" aria-hidden />
                Atrasados<span className="ml-auto text-xs font-normal">{late.total} atividade(s)</span>
              </summary>
              <nav aria-label="Período dos atrasados" className="flex flex-wrap items-center gap-1.5 border-t border-border px-3 py-2 text-xs">
                <span className="text-muted">Vencidos nos últimos:</span>
                {[...LATE_DAYS, null].map((n) => <Link key={n ?? "todos"} href={lateHref(n)} aria-current={lateDays === n ? "true" : undefined} className={cn("rounded-md border px-2 py-1", lateDays === n ? "border-primary bg-primary/10 font-medium text-primary-text" : "border-border hover:bg-surface-2")}>{n ? `${n} dias` : "Todos"}</Link>)}
              </nav>
              {!lateItems.length ? <p className="px-3 py-2 text-sm text-muted">Nada vencido nesse período.</p> : null}
              <ul className="divide-y divide-border border-t border-border">{lateItems.map((i) => <AgendaRow key={`${i.kind}:${i.id}`} item={i} today={today} />)}</ul>
              {!grid && late.pages > 1 ? <div className="p-2">{pager(late, "atrasados", "Paginação dos atrasados")}</div> : null}
            </details>
          </section>
        ) : null}
        <div className={cn("space-y-3", grid && "md:hidden")} data-testid="agenda-list">
          {listDays.map((day) => {
            const items = byDay.get(day) ?? [];
            const isToday = day === today;
            return (
              <section key={day} aria-label={formatYmd(day)} className={cn("overflow-hidden rounded-xl border bg-surface", isToday ? "border-primary/50" : "border-border")}>
                <h3 className="flex items-center gap-3 border-b border-border bg-surface-2/60 px-3 py-2">
                  <span className={cn("inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-lg text-sm font-semibold tabular-nums", isToday ? "bg-primary text-primary-fg" : "border border-border bg-surface text-fg")}>{Number(day.slice(8))}</span>
                  <span className="min-w-0 text-sm">
                    <span className="inline-block font-medium first-letter:uppercase">{WEEK_LONG[weekday(day)]}</span>
                    <span className="text-muted"> · <time dateTime={day} aria-current={isToday ? "date" : undefined}>{formatYmd(day)}</time></span>
                  </span>
                  <span className={cn("ml-auto shrink-0 text-xs", isToday ? "font-medium text-primary-text" : "text-muted")}>{isToday ? "Hoje" : `${items.length} atividade(s)${data.truncated || data.page > 1 ? " nesta página" : ""}`}</span>
                </h3>
                {items.length ? (
                  <ul className="divide-y divide-border">{items.map((i) => <AgendaRow key={`${i.kind}:${i.id}`} item={i} today={today} />)}</ul>
                ) : (
                  <p className="px-3 py-6 text-center text-sm text-muted">Nada marcado para este dia.</p>
                )}
              </section>
            );
          })}
        </div>
        {pager(data, "pagina", "Paginação do período")}
        {undatedItems.length ? (
          <section aria-label="Sem data" className="overflow-hidden rounded-xl border border-border bg-surface" data-testid="agenda-undated">
            <h3 className="flex items-center justify-between border-b border-border bg-surface-2/60 px-3 py-2 text-sm font-medium">Sem data<span className="text-xs font-normal text-muted">{undated.total || undatedItems.length} atividade(s)</span></h3>
            <ul className="divide-y divide-border">{undatedItems.map((i) => <AgendaRow key={`${i.kind}:${i.id}`} item={i} today={today} />)}</ul>
          </section>
        ) : null}
        {pager(undated, "semdata", "Paginação das atividades sem data")}
        {!total && view !== "dia" ? <Card className="px-6 py-8 text-center"><p className="text-sm font-medium">Nenhuma atividade no período.</p><p className="mt-1 text-xs text-muted">Escolha outra data{hasFilters ? " ou limpe os filtros" : " para consultar a agenda"}.</p>{hasFilters ? <Link href={clearHref} className="mt-3 inline-block text-sm underline underline-offset-4">Limpar filtros</Link> : null}</Card> : null}
      </section>
    </div>
    </EventDialogProvider>
    </QuickCompleteProvider>
  );
}
