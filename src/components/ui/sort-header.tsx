import Link from "next/link";

/** Cabeçalho de coluna que ordena pela URL (`?ordem=campo` crescente, `?ordem=-campo` decrescente). */
export function SortHeader({ basePath, params, field, current, label, first = "asc", className }: { basePath: string; params: Record<string, string | undefined>; field: string; current?: string; label: string; first?: "asc" | "desc"; className?: string }) {
  const dir = current === field ? "asc" : current === `-${field}` ? "desc" : null;
  const nextDir = dir ? (dir === "asc" ? "desc" : "asc") : first;
  const q = new URLSearchParams(Object.entries(params).filter((e): e is [string, string] => Boolean(e[1]) && e[0] !== "ordem" && e[0] !== "pagina"));
  q.set("ordem", nextDir === "asc" ? field : `-${field}`);
  return (
    <th scope="col" className={className} aria-sort={dir === "asc" ? "ascending" : dir === "desc" ? "descending" : undefined}>
      <Link href={`${basePath}?${q}`} className="inline-flex items-center gap-1 whitespace-nowrap hover:text-fg">
        {label}
        <span aria-hidden>{dir === "asc" ? "↑" : dir === "desc" ? "↓" : "↕"}</span>
      </Link>
    </th>
  );
}
