/** Escritórios do funil que parecem o mesmo: mesmo nome sem os termos comuns, ou mesmo telefone. */
export const nameKey = (name: string) =>
  name
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/\b(advogados?|advocacia|associados|sociedade|individual|de|da|do|e)\b/g, " ")
    .replace(/[^a-z0-9]+/g, "");

export function duplicateGroups<T extends { id: string; name: string; phone: string | null }>(rows: T[]): T[][] {
  const seen = new Set<string>();
  const groups: T[][] = [];
  const phone = (p: string | null) => {
    const d = p?.replace(/\D/g, "") ?? "";
    return d.length >= 10 ? d.slice(-11) : "";
  };
  for (const keyOf of [(r: T) => nameKey(r.name), (r: T) => phone(r.phone)]) {
    const by = new Map<string, T[]>();
    for (const r of rows) {
      const k = keyOf(r);
      if (k.length >= 4 && !seen.has(r.id)) by.set(k, [...(by.get(k) ?? []), r]);
    }
    for (const g of by.values()) {
      if (g.length < 2) continue;
      groups.push(g);
      for (const r of g) seen.add(r.id);
    }
  }
  return groups;
}
