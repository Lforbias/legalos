import Link from "next/link";
import type { LucideIcon } from "lucide-react";
import { ArrowRight, ArrowUpRight, Bot, Briefcase, CalendarClock, CheckSquare, Clock, FilePlus2, MessageCircle, MessagesSquare, UserPlus, Wallet } from "lucide-react";
import { DEPARTMENTS, type Department } from "@/config/evolution-navigation";
import { COWORK_AREA } from "@/config/office-map";
import { primariosAccess } from "@/lib/primarios/gate";
import { DataError } from "@/components/evolution/data-error";
import { firstName, greetingFor } from "@/modules/auth/login-intro";
import { requireTenant } from "@/server/session";
import { can } from "@/server/context";
import { getIndicators } from "@/server/services/insights.service";
import { coworkUnreadTotal } from "@/server/services/cowork-channel.service";
import { getOfficeOverview } from "@/server/services/office-overview.service";
import { dateToYmd, formatYmd } from "@/lib/dates/ymd";
import { formatDateTime } from "@/lib/dates/format";
import { formatMoneyBR } from "@/lib/validation/money";
import { listConversationsAwaitingReply } from "@/server/services/whatsapp.service";

export const metadata = { title: "Meu Escritório" };

const DEPT_ORDER: Department[] = ["juridico", "atendimento", "comercial", "financeiro", "administracao"];

function localNow(timeZone: string) {
  const now = new Date();
  const hour = Number(new Intl.DateTimeFormat("pt-BR", { hour: "numeric", hourCycle: "h23", timeZone }).format(now));
  const date = new Intl.DateTimeFormat("pt-BR", { weekday: "long", day: "numeric", month: "long", timeZone }).format(now);
  return { hour, date };
}

const TONES = {
  plain: "bg-surface border-border",
  block: "bg-block text-on-block border-transparent",
  grad: "bg-grad border-transparent",
  tint: "bg-tint border-transparent",
};

function Stat({ icon: Icon, label, value, hint, href, tone }: { icon: LucideIcon; label: string; value: number | string; hint?: string; href: string; tone: keyof typeof TONES }) {
  return (
    <Link href={href} className={`flex min-h-[168px] flex-col rounded-2xl border p-5 transition hover:-translate-y-0.5 ${TONES[tone]}`}>
      <span className="flex items-center justify-between gap-2 text-sm opacity-75">
        {label}
        <Icon className="h-4 w-4 shrink-0" aria-hidden />
      </span>
      <span className="mt-auto block break-words pt-6 text-[44px] font-medium leading-none tracking-[-0.055em] tabular-nums">{value}</span>
      <span className="mt-2 block min-h-4 text-[13px] opacity-75">{hint}</span>
    </Link>
  );
}

const PANEL = "rounded-2xl border border-border/60 bg-surface p-5";
const PANEL_TITLE = "text-[19px] font-semibold tracking-[-0.025em]";

export default async function EvolutionLobby() {
  const { ctx, session, organization } = await requireTenant();
  const [ind, indErr] = await getIndicators(ctx).then((r) => [r, false] as const).catch(() => [null, true] as const);
  const coworkOn = can(ctx, "cowork:read");
  const unread = coworkOn ? await coworkUnreadTotal(ctx).catch(() => 0) : 0;
  const { hour, date } = localNow(organization.timezone);
  const name = firstName(session.user.name);
  const mine = ind?.mine;
  // prazos e agenda do escritório: os mesmos dados do Resumo, já filtrados pela permissão de cada pessoa
  const overview = await getOfficeOverview(ctx).catch(() => null);
  const week = mine?.deadlinesNext7 ?? 0;
  const overdue = mine?.deadlinesOverdue ?? 0;
  const waiting = can(ctx, "whatsapp:read") ? await listConversationsAwaitingReply(ctx, { limit: 200 }).then((rows) => rows.length).catch(() => null) : null;
  const finance = overview?.finance ?? null;

  const flows = [
    can(ctx, "whatsapp:read") && can(ctx, "crm:write") ? { href: "/crm/novo", icon: MessageCircle, from: "atendimento" as Department, label: "Atendimento → Comercial", text: "Registrar uma oportunidade no CRM" } : null,
    can(ctx, "crm:read") && can(ctx, "cases:write") ? { href: "/processos/novo", icon: Briefcase, from: "comercial" as Department, label: "Comercial → Jurídico", text: "Iniciar o cadastro de um processo" } : null,
    can(ctx, "cases:read") && can(ctx, "finance:write") ? { href: "/financeiro/lancamentos/novo", icon: Wallet, from: "juridico" as Department, label: "Jurídico → Financeiro", text: "Registrar honorários ou despesas" } : null,
  ].filter((f) => f !== null);

  const shortcuts = [
    can(ctx, "clients:write") ? { href: "/clientes/novo", icon: UserPlus, label: "Novo cliente" } : null,
    can(ctx, "tasks:write") ? { href: "/tarefas/nova", icon: CheckSquare, label: "Nova tarefa" } : null,
    can(ctx, "cases:write") ? { href: "/processos/novo", icon: FilePlus2, label: "Novo processo" } : null,
    can(ctx, "ai:use") ? { href: "/ia", icon: Bot, label: "Perguntar à RUTE" } : null,
  ].filter((s) => s !== null);

  return (
    <div className="mx-auto max-w-[1400px]">
      <header className="mb-6 flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className=" text-[32px] font-medium leading-[1.05] tracking-[-0.045em] sm:text-[44px]">{greetingFor(hour)}{name ? `, ${name}` : ""}</h1>
          {mine?.deadlinesNext7 != null ? (
            <p className="text-[32px] font-medium leading-[1.05] tracking-[-0.045em] sm:text-[44px]">
              {week > 0 ? <>Há <em className="title-accent">{week} {week === 1 ? "prazo" : "prazos"}</em> nos próximos 7 dias.</> : <>Nenhum prazo seu <em className="title-accent">nos próximos 7 dias.</em></>}
            </p>
          ) : null}
        </div>
        <div className="flex flex-wrap items-center gap-3">
        <span className="mr-2 text-sm text-muted first-letter:uppercase">{date}</span>
        {/* carga completa de propósito: é uma rota que devolve outra aplicação */}
        {/* eslint-disable-next-line @next/next/no-html-link-for-pages */}
        {primariosAccess({ ctx }) ? <a href="/primarios" className="inline-flex h-10 items-center rounded-lg border border-border/60 bg-surface px-4 text-xs font-medium text-muted transition hover:bg-surface-2">Primários</a> : null}
        <Link href="/escritorio/juridico" className="inline-flex h-10 items-center gap-2 rounded-lg bg-primary px-5 text-sm font-semibold text-primary-fg transition hover:bg-primary-hover">
          Abrir meu dia <ArrowRight className="h-4 w-4" aria-hidden />
        </Link>
        </div>
      </header>

      <section aria-labelledby="lobby-today" className="mb-8">
        <h2 id="lobby-today" className="sr-only">Minha Mesa hoje</h2>
        {indErr ? <DataError message="Não foi possível carregar o resumo pessoal" /> : (
          <div className="grid grid-cols-2 gap-3 lg:grid-cols-[1fr_1fr_1fr_1.35fr]">
            {mine?.tasksOpen != null ? <Stat icon={CheckSquare} label="Minhas tarefas" value={mine.tasksOpen} href="/tarefas" tone="plain" /> : null}
            {mine?.deadlinesNext7 != null ? <Stat icon={CalendarClock} label="Prazos em 7 dias" value={week} hint={overdue > 0 ? `${overdue} ${overdue === 1 ? "vencido" : "vencidos"}` : "Nenhum vencido"} href={overdue > 0 ? "/prazos?atrasados=1" : "/prazos"} tone="block" /> : null}
            {waiting != null ? <Stat icon={MessageCircle} label="Clientes aguardando" value={waiting >= 200 ? "200+" : waiting} href="/atendimento?f=waiting" tone="grad" />
              : coworkOn ? <Stat icon={MessagesSquare} label="Cowork não lidas" value={unread} href={COWORK_AREA.href} tone="grad" /> : null}
            {finance ? <Stat icon={Wallet} label="A receber em aberto" value={formatMoneyBR(finance.receivableOpen)} hint={`${formatMoneyBR(finance.receivableOverdue)} vencidos`} href="/financeiro/lancamentos?tipo=receber&status=aberto" tone="tint" />
              : mine?.deadlinesOverdue != null ? <Stat icon={Clock} label="Prazos vencidos" value={overdue} href="/prazos?atrasados=1" tone="tint" /> : null}
          </div>
        )}
      </section>

      <section aria-labelledby="lobby-areas">
        <h2 id="lobby-areas" className={`mb-3 ${PANEL_TITLE}`}>Departamentos</h2>
        <ul className="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-6">
          {[
            ...DEPT_ORDER.map((d) => {
              const info = DEPARTMENTS[d];
              return { slug: d as string, href: `/escritorio/${d}`, name: info.name, color: info.color, summary: info.summary,
                note: d === "juridico" && week > 0 ? `${week} ${week === 1 ? "prazo" : "prazos"} na semana` : null };
            }),
            ...(coworkOn ? [{ slug: "cowork", href: COWORK_AREA.href, name: COWORK_AREA.name, color: COWORK_AREA.color, summary: COWORK_AREA.summary,
              note: unread > 0 ? `${unread} não ${unread === 1 ? "lida" : "lidas"}` : null }] : []),
          ].map((area, i) => (
            <li key={area.slug}>
              <Link href={area.href} className="group relative flex h-full min-h-[190px] flex-col rounded-2xl border border-border bg-surface p-4 transition hover:-translate-y-0.5 hover:border-primary/40" data-testid={`lobby-area-${area.slug}`}>
                <span className="flex items-center gap-2 text-xs text-muted" aria-hidden>
                  {String(i + 1).padStart(2, "0")}
                  <span className="h-2 w-2 rounded-full" style={{ background: area.color }} />
                </span>
                <span className="mt-3 text-xl font-semibold leading-tight tracking-[-0.035em]">{area.name}.</span>
                <span className="mt-2 line-clamp-3 text-[13px] leading-relaxed text-muted">{area.summary}</span>
                <span className="mt-auto flex items-end justify-between gap-2 pt-3 text-[13px]">
                  <span>{area.note}</span>
                  <ArrowUpRight className="h-5 w-5 shrink-0 transition group-hover:text-primary" aria-hidden />
                </span>
              </Link>
            </li>
          ))}
        </ul>
      </section>

      {overview?.deadlines || overview?.agenda ? (
        <div className="mt-8 grid gap-3 lg:grid-cols-[1.4fr_1fr]">
          {overview.deadlines ? (
            <section aria-labelledby="lobby-first" className={PANEL}>
              <h2 id="lobby-first" className={PANEL_TITLE}>O que fazer <em className="title-accent">primeiro</em></h2>
              {overview.deadlines.items.length ? (
                <ul className="mt-2">
                  {overview.deadlines.items.map((item) => {
                    const due = dateToYmd(item.dueDate);
                    const late = due < overview.today;
                    return (
                      <li key={item.id} className="border-t border-border/70">
                        <Link href={`/prazos/${item.id}`} className="flex items-center gap-3 py-3 hover:text-primary-text">
                          <span className={`h-2 w-2 shrink-0 rounded-full ${late ? "bg-danger" : due === overview.today ? "bg-warning" : "bg-success"}`} aria-hidden />
                          <span className="min-w-0"><span className="block truncate text-sm font-medium">{item.title}</span><span className="block truncate text-xs text-muted">{item.case.title}</span></span>
                          <span className="ml-auto shrink-0 rounded-lg bg-surface-2 px-2.5 py-1 text-xs">{late ? "Vencido · " : ""}{formatYmd(due)}</span>
                        </Link>
                      </li>
                    );
                  })}
                </ul>
              ) : <p className="mt-3 text-sm text-muted">Nenhum prazo do escritório vencido ou previsto para os próximos 7 dias.</p>}
            </section>
          ) : null}
          {overview.agenda ? (
            <section aria-labelledby="lobby-agenda" className={PANEL}>
              <h2 id="lobby-agenda" className={PANEL_TITLE}>Agenda</h2>
              {overview.agenda.length ? (
                <ul className="mt-2">
                  {overview.agenda.map((item) => (
                    <li key={item.id} className="border-t border-border/70">
                      <Link href={`/agenda/${item.id}`} className="block py-3 hover:text-primary-text">
                        <span className="block truncate text-sm font-medium">{item.title}</span>
                        <span className="block text-xs text-muted">{item.allDay ? "Dia inteiro · " : ""}{formatDateTime(item.startsAt, ctx.timezone)}</span>
                      </Link>
                    </li>
                  ))}
                </ul>
              ) : <p className="mt-3 text-sm text-muted">Nenhum compromisso nos próximos 7 dias.</p>}
            </section>
          ) : null}
        </div>
      ) : null}

      {flows.length > 0 || shortcuts.length > 0 ? (
        <div className="mt-8 grid gap-3 lg:grid-cols-[1.3fr_1fr]">
          {flows.length > 0 ? (
            <section aria-labelledby="department-flows-heading" className="rounded-2xl border border-border/60 bg-surface p-5">
              <h2 id="department-flows-heading" className="text-sm font-semibold">Continue o fluxo entre áreas</h2>
              <ul className="mt-2">
                {flows.map((f) => (
                  <li key={f.href} className="border-t border-border first:border-t-0">
                    <Link href={f.href} className="group flex items-center gap-3 py-3">
                      <f.icon className="h-4 w-4 shrink-0" style={{ color: DEPARTMENTS[f.from].color }} aria-hidden />
                      <span className="min-w-0">
                        <span className="block text-sm font-medium group-hover:text-primary-text">{f.label}</span>
                        <span className="block text-xs text-muted">{f.text}</span>
                      </span>
                      <ArrowRight className="ml-auto h-4 w-4 shrink-0 text-muted" aria-hidden />
                    </Link>
                  </li>
                ))}
              </ul>
            </section>
          ) : null}
          {shortcuts.length > 0 ? (
            <section aria-labelledby="lobby-shortcuts" className="rounded-2xl border border-border/60 bg-surface p-5">
              <h2 id="lobby-shortcuts" className="text-sm font-semibold">Atalhos</h2>
              <ul className="mt-3 grid grid-cols-1 gap-2 sm:grid-cols-2">
                {shortcuts.map((s) => (
                  <li key={s.href}>
                    <Link href={s.href} className="flex items-center gap-2 rounded-xl border border-border px-3 py-2.5 text-sm transition hover:bg-surface-2">
                      <s.icon className="h-4 w-4 shrink-0 text-muted" aria-hidden /> {s.label}
                    </Link>
                  </li>
                ))}
              </ul>
            </section>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
