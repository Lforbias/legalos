import type { Metadata } from "next";
import type { Prisma } from "@prisma/client";
import Link from "next/link";
import { ArrowDown, ArrowUp, RefreshCw, Search, Inbox } from "lucide-react";
import { AccessDenied } from "@/components/layout/access-denied";
import { PageHeader } from "@/components/layout/page-header";
import { formatDate } from "@/lib/dates/format";
import { db } from "@/lib/db/client";
import { legalMailArchivePreviewEnabled } from "@/lib/legalmail-archive-preview";
import { NOTICE_KIND_LABEL, NOTICE_STATUS_LABEL } from "@/modules/inbox/schemas";
import { visibility } from "@/server/services/notice.service";
import { requireTenant } from "@/server/session";

export const metadata: Metadata = { title: "Caixa de entrada judicial" };

const PAGE_SIZE = 20;
type SearchParams = { q?: string; ordem?: string; pagina?: string };

export default async function JudicialInboxPreviewPage({ searchParams }: { searchParams: Promise<SearchParams> }) {
  const { ctx } = await requireTenant();
  if (!legalMailArchivePreviewEnabled()) return <AccessDenied />;
  if (!ctx.isOwner && !ctx.permissions.has("inbox:read")) return <AccessDenied />;

  const sp = await searchParams;
  const q = sp.q?.trim().slice(0, 100) ?? "";
  const sort = sp.ordem === "desc" ? "desc" : "asc";
  const requestedPage = Number.parseInt(sp.pagina ?? "1", 10);
  const page = Number.isSafeInteger(requestedPage) && requestedPage > 0 ? requestedPage : 1;
  const clauses: Prisma.CourtNoticeWhereInput[] = [
    { organizationId: ctx.organizationId, deletedAt: null, status: { in: ["NEW", "DISTRIBUTED"] } },
    visibility(ctx),
  ];
  if (q) clauses.push({
    OR: [
      { title: { contains: q, mode: "insensitive" } },
      { caseNumber: { contains: q } },
      { case: { title: { contains: q, mode: "insensitive" } } },
      { case: { subject: { contains: q, mode: "insensitive" } } },
    ],
  });
  const where: Prisma.CourtNoticeWhereInput = { AND: clauses };

  const total = await db.courtNotice.count({ where });
  const pageCount = Math.max(1, Math.ceil(total / PAGE_SIZE));
  const currentPage = Math.min(page, pageCount);
  const items = await db.courtNotice.findMany({
    where,
    orderBy: [{ receivedAt: sort }, { createdAt: sort }, { id: "asc" }],
    skip: (currentPage - 1) * PAGE_SIZE,
    take: PAGE_SIZE,
    select: {
      id: true,
      title: true,
      kind: true,
      status: true,
      caseNumber: true,
      receivedAt: true,
      case: { select: { id: true, title: true, subject: true, area: true } },
    },
  });

  const queryHref = (next: { q?: string; ordem?: string; pagina?: number }) => {
    const params = new URLSearchParams();
    const nextQuery = next.q ?? q;
    const nextSort = next.ordem ?? sort;
    if (nextQuery) params.set("q", nextQuery);
    if (nextSort !== "asc") params.set("ordem", nextSort);
    if (next.pagina && next.pagina > 1) params.set("pagina", String(next.pagina));
    return `/caixa-de-entrada/entrada${params.size ? `?${params}` : ""}`;
  };

  return (
    <div className="mx-auto max-w-7xl">
      <PageHeader
        title="Caixa de entrada"
        description="Intimações recebidas e ainda não encerradas, vinculadas aos processos do escritório."
        actions={<Link href={queryHref({})} aria-label="Atualizar caixa de entrada" title="Atualizar" className="inline-flex h-10 w-10 items-center justify-center rounded-lg border border-border text-primary-text transition hover:bg-surface-2"><RefreshCw className="h-5 w-5" aria-hidden /></Link>}
      />

      <nav aria-label="Caixa judicial" className="mb-4 flex gap-5 border-b border-border text-sm">
        <Link href="/caixa-de-entrada/entrada" aria-current="page" className="border-b-2 border-primary px-1 pb-3 font-medium text-fg">Entrada</Link>
        <Link href="/caixa-de-entrada/arquivo" className="px-1 pb-3 text-muted hover:text-fg">Acervo</Link>
      </nav>

      <form action="/caixa-de-entrada/entrada" className="mb-5 flex flex-wrap items-end gap-3 rounded-2xl border border-border bg-surface p-3 shadow-sm">
        <label className="min-w-56 flex-1">
          <span className="sr-only">Pesquisar na caixa de entrada</span>
          <span className="flex h-12 items-center gap-3 rounded-xl border border-border bg-background px-4">
            <Search className="h-4 w-4 shrink-0 text-primary-text" aria-hidden />
            <input name="q" defaultValue={q} maxLength={100} placeholder="Pesquisar" className="min-w-0 flex-1 bg-transparent text-sm outline-none placeholder:text-muted" />
          </span>
        </label>
        <label className="text-xs text-muted">
          Ordenação
          <select name="ordem" defaultValue={sort} className="mt-1 block h-10 rounded-lg border border-border bg-background px-3 text-sm text-fg">
            <option value="asc">Crescente</option>
            <option value="desc">Decrescente</option>
          </select>
        </label>
        <button type="submit" className="inline-flex h-10 items-center gap-2 rounded-lg bg-primary px-4 text-sm font-medium text-primary-fg hover:opacity-90"><Search className="h-4 w-4" aria-hidden />Buscar</button>
      </form>

      <div className="mb-2 flex items-center justify-between gap-3 text-sm text-muted">
        <p>{total} intimação(ões) na entrada</p>
        <p className="inline-flex items-center gap-1" aria-label={`Ordenação ${sort === "asc" ? "crescente" : "decrescente"}`}>
          {sort === "asc" ? <ArrowUp className="h-4 w-4" aria-hidden /> : <ArrowDown className="h-4 w-4" aria-hidden />}{sort === "asc" ? "Crescente" : "Decrescente"}
        </p>
      </div>

      <section aria-label="Intimações recebidas" className="max-h-[calc(100dvh-21rem)] overflow-y-auto border-y border-border">
        {items.length === 0 ? (
          <div className="flex min-h-48 flex-col items-center justify-center gap-2 px-6 py-12 text-center">
            <Inbox className="h-8 w-8 text-muted" aria-hidden />
            <p className="font-medium">{q ? "Nenhum resultado para esta pesquisa" : "A caixa de entrada está vazia"}</p>
            <p className="text-sm text-muted">Novas intimações aparecerão aqui para triagem. Esta prévia não consulta tribunais.</p>
          </div>
        ) : (
          <ul>
            {items.map((item) => {
              const title = item.case?.title ?? item.title;
              const subtitle = item.case?.subject || item.case?.area || item.title;
              const row = (
                <div className="flex min-h-[76px] items-center justify-between gap-4 border-b border-border px-4 py-3 transition hover:bg-surface-2">
                  <div className="min-w-0">
                    <p className="truncate text-[15px] font-medium text-fg">{title}</p>
                    <p className="mt-1 truncate text-sm text-muted">{subtitle}</p>
                    <p className="mt-1 text-xs text-muted">{item.caseNumber ?? "Sem número de processo"} · {formatDate(item.receivedAt, ctx.timezone)}</p>
                  </div>
                  <span className="shrink-0 text-sm text-muted">{item.status === "DISTRIBUTED" ? NOTICE_STATUS_LABEL[item.status] : NOTICE_KIND_LABEL[item.kind]}</span>
                </div>
              );
              return <li key={item.id}><Link href={`/caixa-de-entrada/entrada/${item.id}`} className="block focus-visible:outline focus-visible:outline-2 focus-visible:outline-primary">{row}</Link></li>;
            })}
          </ul>
        )}
      </section>

      {pageCount > 1 ? <nav aria-label="Paginação da caixa de entrada" className="mt-4 flex items-center justify-between gap-3 text-sm">
        {currentPage > 1 ? <Link className="rounded-lg border border-border px-3 py-2 hover:bg-surface-2" href={queryHref({ pagina: currentPage - 1 })}>Anterior</Link> : <span />}
        <span className="text-muted">Página {currentPage} de {pageCount}</span>
        {currentPage < pageCount ? <Link className="rounded-lg border border-border px-3 py-2 hover:bg-surface-2" href={queryHref({ pagina: currentPage + 1 })}>Próxima</Link> : <span />}
      </nav> : null}
    </div>
  );
}
