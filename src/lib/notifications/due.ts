// Avisos de prazo e tarefa: um por item. O estágio novo ("vence hoje") substitui o anterior ("vence em 27/12").
type DueLike = { kind: string; link: string | null; dedupeKey: string | null };

const isDue = (n: DueLike) => /^(deadline|task)\.(soon|today|overdue)$/.test(n.kind) && !!n.link;

/** Vencimento (aaaa-mm-dd) gravado na chave do aviso; `null` para os demais avisos. */
export function dueOf(n: DueLike): string | null {
  return isDue(n) ? (n.dedupeKey?.split(":")[2] ?? null) : null;
}

/** Recebe do mais novo para o mais antigo e deixa só o primeiro aviso de cada prazo/tarefa. */
export function onePerDueItem<T extends DueLike>(newestFirst: T[]): T[] {
  const seen = new Set<string>();
  return newestFirst.filter((n) => {
    if (!isDue(n)) return true;
    if (seen.has(n.link!)) return false;
    seen.add(n.link!);
    return true;
  });
}

/** Avisos com vencimento primeiro, do mais urgente ao mais distante; o resto mantém a ordem recebida. */
export function byDueDate<T extends DueLike>(items: T[]): T[] {
  const due = items.filter((n) => dueOf(n)).sort((a, b) => dueOf(a)!.localeCompare(dueOf(b)!));
  return [...due, ...items.filter((n) => !dueOf(n))];
}
