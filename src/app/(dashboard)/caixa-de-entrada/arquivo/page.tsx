import type { Metadata } from "next";
import Link from "next/link";
import { Archive, ArrowDown, ArrowUp, RefreshCw, Search } from "lucide-react";
import { AccessDenied } from "@/components/layout/access-denied";
import { PageHeader } from "@/components/layout/page-header";
import { CASE_STATUS_LABEL } from "@/modules/cases/schemas";
import { legalMailArchivePreviewEnabled } from "@/lib/legalmail-archive-preview";
import { listCases } from "@/server/services/case.service";
import { can } from "@/server/context";
import { requireTenant } from "@/server/session";
import { plural } from "@/lib/format/plural";
import { IntimacoesTabs } from "@/modules/intimacoes/tabs";

export const metadata: Metadata = { title: "Acervo judicial" };

type SearchParams = { q?: string; ordem?: string; pagina?: string };

export default async function JudicialArchivePage({ searchParams }: { searchParams: Promise<SearchParams> }) {
  const { ctx } = await requireTenant();
  if (!legalMailArchivePreviewEnabled()) return <AccessDenied />;
  if (!can(ctx, "cases:read")) return <AccessDenied />;

  const sp = await searchParams;
  const q = sp.q?.trim().slice(0, 80) ?? "";
  const sort = sp.ordem === "desc" ? "desc" : "asc";
  const requestedPage = Number.parseInt(sp.pagina ?? "1", 10);
  const page = Number.isSafeInteger(requestedPage) && requestedPage > 0 ? requestedPage : 1;
  const result = await listCases(ctx, { acervo: "only", q, page, sort });
  const currentPage = Math.min(page, result.pages);

  const queryHref = (next: { q?: string; ordem?: string; pagina?: number }) => {
    const params = new URLSearchParams();
    const nextQuery = next.q ?? q;
    const nextSort = next.ordem ?? sort;
    if (nextQuery) params.set("q", nextQuery);
    if (nextSort !== "asc") params.set("ordem", nextSort);
    if (next.pagina && next.pagina > 1) params.set("pagina", String(next.pagina));
    return `/caixa-de-entrada/arquivo${params.size ? `?${params}` : ""}`;
  };

  return (
    <div className="mx-auto max-w-7xl">
      <IntimacoesTabs ctx={ctx} current="arquivo" />
      <PageHeader
        title="Acervo judicial"
        description="Processos arquivados pelo escritório, preservados fora da carteira ativa."
        actions={
          <Link
            href={queryHref({})}
            aria-label="Atualizar acervo"
            title="Atualizar"
            className="inline-flex h-10 w-10 items-center justify-center rounded-lg border border-border text-primary-text transition hover:bg-surface-2"
          >
            <RefreshCw className="h-5 w-5" aria-hidden />
          </Link>
        }
      />

      <nav aria-label="Caixa judicial" className="mb-4 flex gap-5 border-b border-border text-sm">
        <Link href="/caixa-de-entrada/entrada" className="px-1 pb-3 text-muted hover:text-fg">Entrada</Link>
        <Link href="/caixa-de-entrada/arquivo" aria-current="page" className="border-b-2 border-primary px-1 pb-3 font-medium text-fg">Acervo</Link>
      </nav>

      <form action="/caixa-de-entrada/arquivo" className="mb-5 flex flex-wrap items-end gap-3 rounded-2xl border border-border bg-surface p-3 shadow-sm">
        <label className="min-w-56 flex-1">
          <span className="sr-only">Pesquisar no acervo</span>
          <span className="flex h-12 items-center gap-3 rounded-xl border border-border bg-background px-4">
            <Search className="h-4 w-4 shrink-0 text-primary-text" aria-hidden />
            <input name="q" defaultValue={q} maxLength={80} placeholder="Pesquisar" className="min-w-0 flex-1 bg-transparent text-sm outline-none placeholder:text-muted" />
          </span>
        </label>
        <label className="text-xs text-muted">
          Ordenação
          <select name="ordem" defaultValue={sort} className="mt-1 block h-10 rounded-lg border border-border bg-background px-3 text-sm text-fg">
            <option value="asc">Crescente</option>
            <option value="desc">Decrescente</option>
          </select>
        </label>
        <button type="submit" className="inline-flex h-10 items-center gap-2 rounded-lg bg-primary px-4 text-sm font-medium text-primary-fg hover:opacity-90">
          <Search className="h-4 w-4" aria-hidden />
          Buscar
        </button>
      </form>

      <div className="mb-2 flex items-center justify-between gap-3 text-sm text-muted">
        <p>{result.total} {plural(result.total, "processo", "processos")} no acervo</p>
        <p className="inline-flex items-center gap-1" aria-label={`Ordenação ${sort === "asc" ? "crescente" : "decrescente"}`}>
          {sort === "asc" ? <ArrowUp className="h-4 w-4" aria-hidden /> : <ArrowDown className="h-4 w-4" aria-hidden />}
          {sort === "asc" ? "Crescente" : "Decrescente"}
        </p>
      </div>

      <section aria-label="Processos arquivados" className="max-h-[calc(100dvh-18rem)] overflow-y-auto border-y border-border">
        {result.items.length === 0 ? (
          <div className="flex min-h-48 flex-col items-center justify-center gap-2 px-6 py-12 text-center">
            <Archive className="h-8 w-8 text-muted" aria-hidden />
            <p className="font-medium">{q ? "Nenhum resultado para esta pesquisa" : "O acervo está vazio"}</p>
            <p className="text-sm text-muted">Processos movidos para o acervo aparecerão aqui, sem serem excluídos do escritório.</p>
          </div>
        ) : (
          <ul>
            {result.items.map((item) => {
              const subtitle = item.subject || item.area || "Processo arquivado";
              return (
                <li key={item.id}>
                  <Link href={`/processos/${item.id}`} className="block focus-visible:outline focus-visible:outline-2 focus-visible:outline-primary">
                    <div className="flex min-h-[76px] items-center justify-between gap-4 border-b border-border px-4 py-3 transition hover:bg-surface-2">
                      <div className="min-w-0">
                        <p className="truncate text-[15px] font-medium text-fg">{item.title}</p>
                        <p className="mt-1 truncate text-sm text-muted">{subtitle}</p>
                      </div>
                      <span className="shrink-0 text-sm text-muted">{item.phase || CASE_STATUS_LABEL[item.status]}</span>
                    </div>
                  </Link>
                </li>
              );
            })}
          </ul>
        )}
      </section>

      {result.pages > 1 ? (
        <nav aria-label="Paginação do acervo" className="mt-4 flex items-center justify-between gap-3 text-sm">
          {currentPage > 1 ? <Link className="rounded-lg border border-border px-3 py-2 hover:bg-surface-2" href={queryHref({ pagina: currentPage - 1 })}>Anterior</Link> : <span />}
          <span className="text-muted">Página {currentPage} de {result.pages}</span>
          {currentPage < result.pages ? <Link className="rounded-lg border border-border px-3 py-2 hover:bg-surface-2" href={queryHref({ pagina: currentPage + 1 })}>Próxima</Link> : <span />}
        </nav>
      ) : null}
    </div>
  );
}
