import Link from "next/link";
import { cn } from "@/lib/utils";
import type { Activity, ActivityKind } from "@/server/services/activity.service";

/** Cor e nome de cada tipo de atividade. A cor é a mesma em todas as visões (legenda no topo). */
export const KIND_STYLE: Record<ActivityKind, { label: string; plural: string; dot: string; bar: string; text: string }> = {
  EVENT: { label: "Compromisso", plural: "Compromissos", dot: "bg-accent", bar: "border-l-accent", text: "text-accent-text" },
  DEADLINE: { label: "Prazo", plural: "Prazos", dot: "bg-danger", bar: "border-l-danger", text: "text-danger" },
  TASK: { label: "Tarefa", plural: "Tarefas", dot: "bg-warning", bar: "border-l-warning", text: "text-warning" },
};
/** Audiência é um compromisso do tipo HEARING: mesmo tom do compromisso, rótulo próprio (como no Astrea). */
const HEARING_STYLE = { ...KIND_STYLE.EVENT, label: "Audiência", plural: "Audiências" };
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

const isClosed = (i: Activity) => i.status === "DONE" || i.status === "CANCELED";
export const isOverdue = (i: Activity, today: string) => !!i.date && i.date < today && !isClosed(i);

function timeLabel(i: Activity): string {
  if (i.time) return i.time;
  if (i.kind === "EVENT") return "Dia todo";
  return i.kind === "DEADLINE" ? "Prazo" : "Tarefa";
}

function tooltip(i: Activity): string {
  return [styleOf(i).label, i.time, i.title, i.caseTitle, i.assigneeName].filter(Boolean).join(" · ");
}

/** Uma linha na grade do mês: bolinha da cor do tipo, hora e título. */
export function MonthChip({ item, today }: { item: Activity; today: string }) {
  const s = styleOf(item);
  const late = isOverdue(item, today);
  return (
    <Link
      href={item.href}
      title={tooltip(item)}
      data-testid="agenda-chip"
      className={cn(
        "flex min-w-0 items-center gap-1.5 rounded px-1.5 py-0.5 text-xs leading-5 hover:bg-surface-3 focus-visible:outline-2 focus-visible:outline-primary",
        isClosed(item) && "text-muted line-through",
      )}
    >
      <span className={cn("h-1.5 w-1.5 shrink-0 rounded-full", s.dot)} aria-hidden />
      <span className="sr-only">{s.label}: </span>
      {item.time ? <span className="shrink-0 tabular-nums text-muted">{item.time}</span> : null}
      <span className={cn("truncate", late && "font-medium text-danger")}>{tameCaps(item.title)}</span>
    </Link>
  );
}

/** Cartão compacto da semana: faixa colorida à esquerda, hora, título em até 2 linhas, processo e responsável. */
export function WeekItem({ item, today }: { item: Activity; today: string }) {
  const s = styleOf(item);
  const late = isOverdue(item, today);
  const who = shortName(item.assigneeName);
  return (
    <Link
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
      {item.caseTitle ? <span className="mt-0.5 block truncate text-muted">{tameCaps(item.caseTitle)}</span> : null}
      {who ? <span className="mt-0.5 block truncate text-muted">{who}</span> : null}
    </Link>
  );
}

/** Linha da visão Dia/Lista (e do mês no celular): hora | título + processo + responsável | tipo. */
export function AgendaRow({ item, today }: { item: Activity; today: string }) {
  const s = styleOf(item);
  const late = isOverdue(item, today);
  return (
    <li>
      <Link
        href={item.href}
        title={tooltip(item)}
        data-testid="agenda-row"
        className="grid grid-cols-[4.25rem_1fr] items-start gap-3 px-3 py-2.5 transition-colors hover:bg-surface-2 focus-visible:outline-2 focus-visible:outline-primary sm:grid-cols-[4.75rem_1fr_auto]"
      >
        <span className={cn("pt-0.5 text-xs font-medium tabular-nums", item.time ? "text-fg" : "text-muted")}>{item.time ?? (item.kind === "EVENT" ? "Dia todo" : "—")}</span>
        <span className="min-w-0">
          <span className={cn("flex items-start gap-2 text-sm font-medium", isClosed(item) && "text-muted line-through")}>
            <span className={cn("mt-1.5 h-2 w-2 shrink-0 rounded-full", s.dot)} aria-hidden />
            <span className="break-words">{tameCaps(item.title)}</span>
          </span>
          <span className="mt-0.5 block truncate pl-4 text-xs text-muted">
            {[item.caseTitle ? tameCaps(item.caseTitle) : null, item.assigneeName].filter(Boolean).join(" · ") || " "}
          </span>
        </span>
        <span className="col-start-2 flex flex-wrap items-center gap-1.5 pl-4 sm:col-start-3 sm:pl-0">
          {late ? <span className="rounded-full bg-danger-bg px-2 py-0.5 text-[11px] font-medium text-danger">Atrasado</span> : null}
          {item.originalStatus === "DRAFT" ? <span className="rounded-full bg-warning-bg px-2 py-0.5 text-[11px] font-medium text-warning">Aguardando validação</span> : null}
          {item.status === "DONE" ? <span className="rounded-full bg-success-bg px-2 py-0.5 text-[11px] font-medium text-success">Concluído</span> : null}
          <span className={cn("text-[11px] font-medium", s.text)}>{s.label}</span>
        </span>
      </Link>
    </li>
  );
}

/** Legenda com a contagem de cada tipo no período (e quantos estão atrasados). */
export function AgendaSummary({ items, today, truncated }: { items: Activity[]; today: string; truncated: boolean }) {
  const count = (k: ActivityKind) => items.filter((i) => i.kind === k && !i.hearing).length;
  const hearings = items.filter((i) => i.hearing).length;
  const late = items.filter((i) => isOverdue(i, today)).length;
  return (
    <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-muted" aria-label="Resumo do período">
      {(Object.keys(KIND_STYLE) as ActivityKind[]).map((k) => (
        <span key={k} className="inline-flex items-center gap-1.5">
          <span className={cn("h-2 w-2 rounded-full", KIND_STYLE[k].dot)} aria-hidden />
          <span className="font-medium text-fg tabular-nums">{count(k)}</span> {KIND_STYLE[k].plural.toLocaleLowerCase("pt-BR")}
        </span>
      ))}
      <span className="inline-flex items-center gap-1.5">
        <span className={cn("h-2 w-2 rounded-full", HEARING_STYLE.dot)} aria-hidden />
        <span className="font-medium text-fg tabular-nums">{hearings}</span> audiências
      </span>
      {late ? <span className="font-medium text-danger">{late} atrasado(s)</span> : null}
      {truncated ? <span>Mostrando até 300; use os filtros para ver menos.</span> : null}
    </div>
  );
}
