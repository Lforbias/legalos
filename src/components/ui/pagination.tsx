import { ChevronLeft, ChevronRight } from "lucide-react";
import Link from "next/link";
import { plural } from "@/lib/format/plural";

/** Números de página a mostrar: primeira, última e a vizinhança da atual; `null` vira reticências. */
export function pageWindow(page: number, pages: number): (number | null)[] {
  const keep = new Set([1, pages, page - 2, page - 1, page, page + 1, page + 2]);
  const nums = [...keep].filter((n) => n >= 1 && n <= pages).sort((a, b) => a - b);
  const out: (number | null)[] = [];
  nums.forEach((n, i) => {
    if (i > 0) {
      const gap = n - (nums[i - 1] ?? n);
      if (gap === 2) out.push(n - 1);
      else if (gap > 2) out.push(null);
    }
    out.push(n);
  });
  return out;
}

const BTN = "flex h-8 min-w-8 items-center justify-center gap-1 rounded-md border border-border px-2.5 hover:bg-surface-2";

/**
 * Paginação por URL (`?pagina=N`), sem JavaScript no cliente: números de página, anterior/próxima,
 * "ir para a página" e, se `pageSize` e `pageSizes` vierem, o tamanho da página (`?tamanho=N`).
 * Os filtros em `params` são mantidos em todos os links e formulários.
 */
export function Pagination({ basePath, params, page, pages, total, pageSize, pageSizes, param = "pagina", label = "Paginação", noun = ["resultado", "resultados"], countShownAbove }: { basePath: string; params: Record<string, string | undefined>; page: number; pages: number; total: number; pageSize?: number; pageSizes?: readonly number[]; param?: string; label?: string; noun?: [string, string]; countShownAbove?: boolean }) {
  const kept = Object.entries(params).filter((e): e is [string, string] => Boolean(e[1]) && e[0] !== param);
  const href = (p: number) => {
    const sp = new URLSearchParams(kept);
    if (p > 1) sp.set(param, String(p));
    const qs = sp.toString();
    return qs ? `${basePath}?${qs}` : basePath;
  };
  const from = total === 0 ? 0 : pageSize ? (page - 1) * pageSize + 1 : undefined;
  const to = pageSize ? Math.min(total, page * pageSize) : undefined;
  // Uma página só: basta a contagem (e nada, se a tela já a mostra no topo). O tamanho da página continua acessível.
  const single = pages <= 1;
  if (single && countShownAbove) return null;
  const word = plural(total, noun[0], noun[1]);
  return (
    <nav aria-label={label} className="mt-3 flex flex-wrap items-center justify-between gap-x-4 gap-y-2 text-xs text-muted" data-testid="pagination">
      <span data-testid="pagination-summary">
        {single ? `${total} ${word}` : `${from !== undefined && to !== undefined && total > 0 ? `${from}–${to} de ${total}` : total} ${word} · página ${page} de ${pages}`}
      </span>
      <div className="flex flex-wrap items-center gap-2">
        {pages > 1 ? (
          <div className="flex flex-wrap items-center gap-1">
            {page > 1 ? (
              <Link href={href(page - 1)} rel="prev" className={BTN}>
                <ChevronLeft className="h-4 w-4" aria-hidden /> Anterior
              </Link>
            ) : null}
            {pageWindow(page, pages).map((n, i) =>
              n === null ? (
                <span key={`gap-${i}`} aria-hidden className="px-1">…</span>
              ) : n === page ? (
                <span key={n} aria-current="page" aria-label={`Página ${n}, atual`} className="flex h-8 min-w-8 items-center justify-center rounded-md border border-border bg-surface-3 px-2.5 font-medium text-fg">{n}</span>
              ) : (
                <Link key={n} href={href(n)} aria-label={`Ir para a página ${n}`} className={BTN}>{n}</Link>
              ),
            )}
            {page < pages ? (
              <Link href={href(page + 1)} rel="next" className={BTN}>
                Próxima <ChevronRight className="h-4 w-4" aria-hidden />
              </Link>
            ) : null}
          </div>
        ) : null}
        {pages > 1 ? (
          <form method="get" action={basePath} className="flex items-center gap-1" aria-label="Ir para a página">
            {kept.map(([k, v]) => <input key={k} type="hidden" name={k} value={v} />)}
            <label htmlFor={`${param}-ir`} className="sr-only">Ir para a página</label>
            <span aria-hidden>Ir para</span>
            <input id={`${param}-ir`} name={param} type="number" inputMode="numeric" min={1} max={pages} defaultValue={page} className="h-8 w-16 rounded-md border border-border bg-surface px-2 text-fg" />
            <button type="submit" className={BTN}>Ir</button>
          </form>
        ) : null}
        {pageSize && pageSizes && pageSizes.length > 0 ? (
          <form method="get" action={basePath} className="flex items-center gap-1" aria-label="Itens por página">
            {kept.filter(([k]) => k !== "tamanho").map(([k, v]) => <input key={k} type="hidden" name={k} value={v} />)}
            <label htmlFor="pagina-tamanho">Por página</label>
            <select id="pagina-tamanho" name="tamanho" defaultValue={String(pageSize)} className="h-8 rounded-md border border-border bg-surface px-2 text-fg">
              {pageSizes.map((n) => <option key={n} value={n}>{n}</option>)}
            </select>
            <button type="submit" className={BTN}>Aplicar</button>
          </form>
        ) : null}
      </div>
    </nav>
  );
}
