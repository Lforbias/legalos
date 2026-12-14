import type { Metadata } from "next";
import Link from "next/link";
import { ChevronLeft, ChevronRight, Plus } from "lucide-react";
import { AccessDenied } from "@/components/layout/access-denied";
import { PageActionsMenu } from "@/components/layout/page-actions-menu";
import { PageHeader } from "@/components/layout/page-header";
import { FilterPanel } from "@/components/layout/filter-panel";
import { Alert } from "@/components/ui/alert";
import { buttonVariants } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Field, Input, Select } from "@/components/ui/form";
import { AgendaRow, AgendaSummary, MonthChip, WeekItem } from "@/modules/agenda/calendar";
import { addDays, formatYmd, isYmd, todayYmd, weekday } from "@/lib/dates/ymd";
import { cn } from "@/lib/utils";
import { can } from "@/server/context";
import { activityFilterSchema, listActivities, type Activity } from "@/server/services/activity.service";
import { listActiveMembers } from "@/server/services/members";
import { requireTenant } from "@/server/session";

export const metadata: Metadata = { title: "Agenda" };
const MONTHS = ["janeiro", "fevereiro", "março", "abril", "maio", "junho", "julho", "agosto", "setembro", "outubro", "novembro", "dezembro"];
const WEEK = ["dom", "seg", "ter", "qua", "qui", "sex", "sáb"];
const WEEK_LONG = ["domingo", "segunda-feira", "terça-feira", "quarta-feira", "quinta-feira", "sexta-feira", "sábado"];
/** Quantas atividades cabem num dia da grade do mês antes do "+N mais". */
const MONTH_CELL_MAX = 3;
const VIEWS = [{ value: "dia", label: "Dia" }, { value: "semana", label: "Semana" }, { value: "mes", label: "Mês" }, { value: "lista", label: "Lista" }] as const;
type SearchParams = { mes?: string; data?: string; visao?: string; tipo?: string; responsavel?: string; closed?: string };

export default async function AgendaPage({ searchParams }: { searchParams: Promise<SearchParams> }) {
  const { ctx } = await requireTenant();
  if (!can(ctx, "deadlines:read") && !can(ctx, "tasks:read")) return <AccessDenied />;
  const sp = await searchParams;
  const today = todayYmd(ctx.timezone);
  const selected = sp.data && isYmd(sp.data) ? sp.data : /^\d{4}-(0[1-9]|1[0-2])$/.test(sp.mes ?? "") ? `${sp.mes}-01` : today;
  const view = VIEWS.some((v) => v.value === sp.visao) ? sp.visao! : "mes";
  const ym = selected.slice(0, 7);
  const first = `${ym}-01`;
  const from = view === "dia" ? selected : view === "semana" ? addDays(selected, -((weekday(selected) + 6) % 7)) : view === "mes" ? addDays(first, -weekday(first)) : selected;
  const monthDays = new Date(Date.UTC(Number(ym.slice(0, 4)), Number(ym.slice(5, 7)), 0)).getUTCDate();
  // mês: só as semanas que o mês ocupa (4 a 6 linhas), em vez de sempre 6
  const length = view === "dia" ? 1 : view === "semana" ? 7 : view === "mes" ? Math.ceil((weekday(first) + monthDays) / 7) * 7 : 31;
  const to = addDays(from, length - 1);
  const filters = activityFilterSchema.safeParse({ from, to, kind: sp.tipo || undefined, assigneeId: sp.responsavel || undefined, includeClosed: sp.closed === "1" });
  const [data, members] = await Promise.all([
    listActivities(ctx, filters.success ? filters.data : { from, to }),
    listActiveMembers(ctx),
  ]);
  const days = Array.from({ length }, (_, i) => addDays(from, i));
  const byDay = new Map<string, Activity[]>();
  for (const item of data.items) if (item.date) byDay.set(item.date, [...(byDay.get(item.date) ?? []), item]);
  // No dia: compromissos com hora primeiro (em ordem), depois os de dia todo, prazos e tarefas.
  const rank = (i: Activity) => (i.kind === "EVENT" ? (i.time ? 0 : 1) : i.kind === "DEADLINE" ? 2 : 3);
  for (const list of byDay.values()) list.sort((a, b) => rank(a) - rank(b) || (a.time ?? "").localeCompare(b.time ?? ""));
  const grid = view === "mes" || view === "semana";
  // Lista (e mês/semana no celular): só os dias com atividade; no Dia, o próprio dia mesmo vazio.
  const listDays = days.filter((d) => view === "dia" || ((byDay.get(d)?.length ?? 0) > 0 && (view !== "mes" || d.startsWith(ym))));
  const shifted = (direction: number) => view === "mes"
    ? new Date(Date.UTC(Number(ym.slice(0, 4)), Number(ym.slice(5, 7)) - 1 + direction, 1)).toISOString().slice(0, 10)
    : addDays(selected, direction * (view === "dia" ? 1 : view === "semana" ? 7 : 31));
  const href = (date: string, nextView = view) => `/agenda?${new URLSearchParams({
    data: date, visao: nextView,
    ...(sp.tipo ? { tipo: sp.tipo } : {}),
    ...(sp.responsavel ? { responsavel: sp.responsavel } : {}),
    ...(sp.closed ? { closed: sp.closed } : {}),
  })}`;
  const periodTitle = view === "mes" ? `${MONTHS[Number(ym.slice(5, 7)) - 1]} de ${ym.slice(0, 4)}`
    : view === "dia" ? formatYmd(selected) : `${formatYmd(from)} a ${formatYmd(to)}`;
  const hasFilters = Boolean(sp.tipo || sp.responsavel || sp.closed === "1");
  const clearHref = `/agenda?${new URLSearchParams({ data: selected, visao: view })}`;
  const actions = [
    { href: "/gestao", label: "Ver no quadro de gestão" },
    ...(can(ctx, "deadlines:read") ? [{ href: "/prazos", label: "Lista de prazos" }] : []),
    ...(can(ctx, "tasks:write") ? [{ href: "/tarefas/nova", label: "Nova tarefa" }] : []),
  ];

  return (
    <div className="mx-auto max-w-7xl space-y-5">
      <PageHeader title="Agenda" description="Organize o dia do escritório: compromissos, tarefas e prazos em um só lugar." actions={
        <>
          <PageActionsMenu items={actions} label="Mais ações da agenda" />
          {can(ctx, "deadlines:write") || can(ctx, "tasks:write") ? (
            <Link href={`/agenda/novo?data=${selected}`} className={buttonVariants({})}><Plus className="h-4 w-4" aria-hidden /> Novo compromisso</Link>
          ) : null}
        </>
      } />

      <FilterPanel label="Filtros da agenda" activeCount={[sp.tipo, sp.responsavel, sp.closed === "1"].filter(Boolean).length}>
      <form method="get" className="grid items-end gap-3 sm:grid-cols-2 xl:grid-cols-[170px_1fr_1fr_auto_auto]" role="search" aria-label="Filtrar agenda">
        <input type="hidden" name="visao" value={view} />
        <Field label="Data de referência" htmlFor="ad"><Input id="ad" name="data" type="date" defaultValue={selected} /></Field>
        <Field label="Tipo" htmlFor="ak"><Select id="ak" name="tipo" defaultValue={sp.tipo ?? ""}><option value="">Todas as atividades</option><option value="TASK">Tarefas</option><option value="EVENT">Compromissos</option><option value="DEADLINE">Prazos</option></Select></Field>
        <Field label="Responsável" htmlFor="ar"><Select id="ar" name="responsavel" defaultValue={sp.responsavel ?? ""}><option value="">Todos os responsáveis</option>{members.map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}</Select></Field>
        <label className="flex min-h-10 items-center gap-2 rounded-lg border border-border px-3 text-sm text-muted"><input name="closed" type="checkbox" value="1" defaultChecked={sp.closed === "1"} className="h-4 w-4 accent-primary" />Incluir concluídos/cancelados</label>
        <button type="submit" className={buttonVariants({ variant: "secondary" })}>Aplicar filtros</button>
        {hasFilters ? <Link href={clearHref} className="text-xs text-muted underline underline-offset-4 sm:col-span-2 xl:col-span-full">Limpar filtros</Link> : null}
      </form>
      </FilterPanel>
      {!filters.success ? <Alert tone="error">Filtro inválido; mostrando todos os tipos e responsáveis no período.</Alert> : null}

      <section aria-label="Calendário" className="space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div className="flex flex-wrap items-center gap-3">
            <div className="inline-flex items-center rounded-lg border border-border bg-surface p-0.5">
              <Link href={href(shifted(-1))} aria-label={view === "mes" ? "Mês anterior" : "Período anterior"} className="rounded-md p-2 text-muted transition-colors hover:bg-surface-2 hover:text-fg focus-visible:outline-2 focus-visible:outline-primary"><ChevronLeft className="h-4 w-4" aria-hidden /></Link>
              <Link href={href(shifted(1))} aria-label={view === "mes" ? "Próximo mês" : "Próximo período"} className="rounded-md p-2 text-muted transition-colors hover:bg-surface-2 hover:text-fg focus-visible:outline-2 focus-visible:outline-primary"><ChevronRight className="h-4 w-4" aria-hidden /></Link>
            </div>
            <h2 className="text-lg font-semibold tracking-tight first-letter:uppercase">{periodTitle}</h2>
            <Link href={href(today)} className={buttonVariants({ variant: "ghost" })}>Hoje</Link>
          </div>
          <nav aria-label="Visualização da agenda" className="inline-flex max-w-full flex-wrap rounded-lg border border-border bg-surface p-1">
            {VIEWS.map((v) => <Link key={v.value} href={href(selected, v.value)} aria-current={view === v.value ? "page" : undefined} className={cn("rounded-md px-3 py-1.5 text-sm transition-colors focus-visible:outline-2 focus-visible:outline-primary", view === v.value ? "bg-surface-3 font-medium text-fg" : "text-muted hover:text-fg")}>{v.label}</Link>)}
          </nav>
        </div>
        <AgendaSummary items={data.items} today={today} truncated={data.truncated} />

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
                  <span className={cn("ml-auto shrink-0 text-xs", isToday ? "font-medium text-primary-text" : "text-muted")}>{isToday ? "Hoje" : `${items.length} atividade(s)`}</span>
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
        {!data.total && view !== "dia" ? <Card className="px-6 py-8 text-center"><p className="text-sm font-medium">Nenhuma atividade no período.</p><p className="mt-1 text-xs text-muted">Escolha outra data{hasFilters ? " ou limpe os filtros" : " para consultar a agenda"}.</p>{hasFilters ? <Link href={clearHref} className="mt-3 inline-block text-sm underline underline-offset-4">Limpar filtros</Link> : null}</Card> : null}
      </section>
    </div>
  );
}
