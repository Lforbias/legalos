import Link from "next/link";
import { TriangleAlert } from "lucide-react";
import { cn } from "@/lib/utils";
import { formatPhone } from "@/lib/format/phone";
import { ActivityLink } from "./event-dialog";
import { QuickComplete } from "./quick-complete";
import type { Activity, ActivityKind } from "@/server/services/activity.service";
import { plural } from "@/lib/format/plural";

/** Cor e nome de cada tipo de atividade. A cor é a mesma em todas as visões (legenda no topo). */
export const KIND_STYLE: Record<ActivityKind, { label: string; plural: string; dot: string; bar: string; text: string }> = {
  EVENT: { label: "Evento", plural: "Eventos", dot: "bg-accent", bar: "border-l-accent", text: "text-accent-text" },
  DEADLINE: { label: "Prazo", plural: "Prazos", dot: "bg-danger", bar: "border-l-danger", text: "text-danger" },
  TASK: { label: "Tarefa", plural: "Tarefas", dot: "bg-warning", bar: "border-l-warning", text: "text-warning" },
};
/** Audiência é um compromisso do tipo HEARING: cor própria (roxo) para ser achada num olhar. */
const HEARING_STYLE = { label: "Audiência", plural: "Audiências", dot: "bg-purple-600", bar: "border-l-purple-600", text: "text-purple-700 dark:text-purple-300" };
export const styleOf = (i: Activity) => (i.hearing ? HEARING_STYLE : KIND_STYLE[i.kind]);

/** Títulos digitados TODO EM MAIÚSCULAS ficam em caixa normal na tela (o original aparece ao passar o mouse). */
export function tameCaps(text: string): string {
  const letters = text.replace(/[^\p{L}]/gu, "");
  if (letters.length < 6) return text;
  const upper = letters.replace(/[^\p{Lu}]/gu, "").length;
  if (upper / letters.length < 0.8) return text;
  const lower = text.toLocaleLowerCase("pt-BR");
  return lower.charAt(0).toLocaleUpperCase("pt-BR") + lower.slice(1);
}

/** "Marina Freire Dias" → "Marina F." */
export function shortName(name: string | null): string | null {
  if (!name) return null;
  const parts = name.trim().split(/\s+/);
  return parts.length > 1 ? `${parts[0]} ${parts[parts.length - 1]!.charAt(0)}.` : parts[0]!;
}

/** "Maria Souza · (71) 99999-0000" (o telefone só vem nas reuniões). */
const clientLabel = (i: Activity) => (i.clientName ? [tameCaps(i.clientName), i.clientPhone ? formatPhone(i.clientPhone) : null].filter(Boolean).join(" · ") : null);

/** Tarefa e evento concluem com um clique; prazo exige conferência na ficha e audiência, o registro do resultado. */
const completable = (i: Activity) => i.canWrite && i.kind !== "DEADLINE" && !i.hearing && !isClosed(i);

/** Audiência aberta cujo horário já chegou: em vez do ✓, pergunta o que aconteceu. */
function HearingResultLink({ item, className }: { item: Activity; className?: string }) {
  if (!item.hearing || !item.started || !item.canWrite || isClosed(item)) return null;
  return <Link href={`/agenda/${item.id}/resultado`} aria-label={`Registrar resultado: ${item.title}`} className={cn("text-xs font-medium underline underline-offset-4", HEARING_STYLE.text, className)}>Registrar resultado</Link>;
}

const isClosed = (i: Activity) => i.status === "DONE" || i.status === "CANCELED";
export const isOverdue = (i: Activity, today: string) => !!i.date && i.date < today && !isClosed(i);

function timeLabel(i: Activity): string {
  if (i.time) return i.time;
  if (i.kind === "EVENT") return "Dia todo";
  return i.kind === "DEADLINE" ? "Prazo" : "Tarefa";
}

function tooltip(i: Activity): string {
  return [styleOf(i).label, i.time, i.title, clientLabel(i), i.caseTitle, i.assigneeName].filter(Boolean).join(" · ");
}

/** Uma linha na grade do mês: bolinha da cor do tipo, hora e título. */
export function MonthChip({ item, today }: { item: Activity; today: string }) {
  const s = styleOf(item);
  const late = isOverdue(item, today);
  const quick = completable(item);
  return (
    <div className="flex min-w-0 flex-wrap items-center">
    {quick ? <QuickComplete kind={item.kind as "TASK" | "EVENT"} id={item.id} title={item.title} size="chip" /> : null}
    <ActivityLink
      eventId={item.kind === "EVENT" ? item.id : undefined}
      href={item.href}
      title={tooltip(item)}
      data-testid="agenda-chip"
      className={cn(
        "flex min-w-0 flex-1 items-center gap-1.5 rounded px-1.5 py-0.5 text-xs leading-5 hover:bg-surface-3 focus-visible:outline-2 focus-visible:outline-primary",
        isClosed(item) && "text-muted line-through",
      )}
    >
      <span className={cn("h-1.5 w-1.5 shrink-0 rounded-full", s.dot)} aria-hidden />
      <span className="sr-only">{s.label}: </span>
      {late ? <><TriangleAlert className="h-3 w-3 shrink-0 text-danger" aria-hidden /><span className="sr-only">Atrasado: </span></> : null}
      {item.time ? <span className="shrink-0 tabular-nums text-muted">{item.time}</span> : null}
      <span className={cn("line-clamp-2 min-w-0 break-words", late && "font-medium text-danger")}>{tameCaps(item.title)}</span>
    </ActivityLink>
    <HearingResultLink item={item} className="basis-full px-1.5" />
    </div>
  );
}

/** Cartão compacto da semana: faixa colorida à esquerda, hora, título em até 2 linhas, processo e responsável. */
export function WeekItem({ item, today }: { item: Activity; today: string }) {
  const s = styleOf(item);
  const late = isOverdue(item, today);
  const who = shortName(item.assigneeName);
  return (
    <div className="relative">
    <ActivityLink
      eventId={item.kind === "EVENT" ? item.id : undefined}
      href={item.href}
      title={tooltip(item)}
      data-testid="agenda-week-item"
      className={cn(
        "block min-w-0 rounded-md border border-border border-l-[3px] bg-surface px-2 py-1.5 text-xs transition-colors hover:bg-surface-2 focus-visible:outline-2 focus-visible:outline-primary",
        s.bar,
        isClosed(item) && "opacity-60",
      )}
    >
      <span className="flex items-center justify-between gap-2 text-[11px] text-muted">
        <span className={cn("font-medium", s.text)}>{timeLabel(item)}</span>
        {late ? <span className="font-medium text-danger">Atrasado</span> : null}
      </span>
      <span className={cn("mt-0.5 line-clamp-2 break-words font-medium text-fg", isClosed(item) && "line-through")}>{tameCaps(item.title)}</span>
      {item.clientName ? <span className="mt-0.5 block break-words text-fg">{clientLabel(item)}</span> : null}
      {item.caseTitle ? <span className="mt-0.5 block truncate text-muted">{tameCaps(item.caseTitle)}</span> : null}
      {who ? <span className="mt-0.5 block truncate text-muted">{who}</span> : null}
      {completable(item) ? <span className="block h-7" aria-hidden /> : null}
    </ActivityLink>
    <HearingResultLink item={item} className="mt-1 block px-1" />
    {completable(item) ? <span className="absolute bottom-1 right-1"><QuickComplete kind={item.kind as "TASK" | "EVENT"} id={item.id} title={item.title} /></span> : null}
    </div>
  );
}

/** Linha da visão Dia/Lista (e do mês no celular): hora | título + processo + responsável | tipo. */
export function AgendaRow({ item, today }: { item: Activity; today: string }) {
  const s = styleOf(item);
  const late = isOverdue(item, today);
  return (
    <li className="flex flex-wrap items-start">
      <span className="flex w-10 shrink-0 justify-center pt-2">
        {completable(item) ? <QuickComplete kind={item.kind as "TASK" | "EVENT"} id={item.id} title={item.title} /> : null}
      </span>
      <ActivityLink
      eventId={item.kind === "EVENT" ? item.id : undefined}
        href={item.href}
        title={tooltip(item)}
        data-testid="agenda-row"
        className="grid min-w-0 flex-1 grid-cols-[4.25rem_1fr] items-start gap-3 pr-3 py-2.5 transition-colors hover:bg-surface-2 focus-visible:outline-2 focus-visible:outline-primary sm:grid-cols-[4.75rem_1fr_auto]"
      >
        <span className={cn("pt-0.5 text-xs font-medium tabular-nums", item.time ? "text-fg" : "text-muted")}>{item.time ?? (item.kind === "EVENT" ? "Dia todo" : "—")}</span>
        <span className="min-w-0">
          <span className={cn("flex items-start gap-2 text-sm font-medium", isClosed(item) && "text-muted line-through")}>
            <span className={cn("mt-1.5 h-2 w-2 shrink-0 rounded-full", s.dot)} aria-hidden />
            <span className="break-words">{tameCaps(item.title)}</span>
          </span>
          <span className="mt-0.5 block truncate pl-4 text-xs text-muted">
            {[clientLabel(item), item.caseTitle ? tameCaps(item.caseTitle) : null, item.assigneeName].filter(Boolean).join(" · ") || " "}
          </span>
        </span>
        <span className="col-start-2 flex flex-wrap items-center gap-1.5 pl-4 sm:col-start-3 sm:pl-0">
          {late ? <span className="rounded-full bg-danger-bg px-2 py-0.5 text-[11px] font-medium text-danger">Atrasado</span> : null}
          {item.originalStatus === "DRAFT" ? <span className="rounded-full bg-warning-bg px-2 py-0.5 text-[11px] font-medium text-warning">Aguardando validação</span> : null}
          {item.status === "DONE" ? <span className="rounded-full bg-success-bg px-2 py-0.5 text-[11px] font-medium text-success">Concluído</span> : null}
          <span className={cn("text-[11px] font-medium", s.text)}>{s.label}</span>
        </span>
      </ActivityLink>
      <HearingResultLink item={item} className="mb-2 basis-full pl-10" />
    </li>
  );
}

/** Legenda com a contagem real (do banco) de cada tipo e dos atrasados, independente da página exibida. */
export function AgendaSummary({ counts, overdue, pastEvents = 0 }: { counts: Record<ActivityKind | "HEARING", number>; overdue: number; pastEvents?: number }) {
  return (
    <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-muted" aria-label="Resumo do período">
      {(Object.keys(KIND_STYLE) as ActivityKind[]).map((k) => (
        <span key={k} className="inline-flex items-center gap-1.5">
          <span className={cn("h-2 w-2 rounded-full", KIND_STYLE[k].dot)} aria-hidden />
          <span className="font-medium text-fg tabular-nums">{counts[k]}</span> {plural(counts[k], KIND_STYLE[k].label, KIND_STYLE[k].plural).toLocaleLowerCase("pt-BR")}
        </span>
      ))}
      <span className="inline-flex items-center gap-1.5">
        <span className={cn("h-2 w-2 rounded-full", HEARING_STYLE.dot)} aria-hidden />
        <span className="font-medium text-fg tabular-nums">{counts.HEARING}</span> {plural(counts.HEARING, "audiência", "audiências")}
      </span>
      {overdue ? <span className="inline-flex items-center gap-1 font-medium text-danger"><TriangleAlert className="h-3 w-3" aria-hidden />{overdue} {plural(overdue, "atrasado", "atrasados")}</span> : null}
      {pastEvents ? <span className="inline-flex items-center gap-1 font-medium text-warning">{pastEvents} {plural(pastEvents, "compromisso sem resultado", "compromissos sem resultado")}</span> : null}
    </div>
  );
}
