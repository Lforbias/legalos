import type { Metadata } from "next";
import Link from "next/link";
import { Plus, Search } from "lucide-react";
import { AccessDenied } from "@/components/layout/access-denied";
import { PageHeader } from "@/components/layout/page-header";
import { FilterPanel } from "@/components/layout/filter-panel";
import { Pagination } from "@/components/ui/pagination";
import { Badge } from "@/components/ui/badge";
import { buttonVariants, buttonVariants as bv } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Alert } from "@/components/ui/alert";
import { Input, Select } from "@/components/ui/form";
import { dateToYmd, formatYmd, todayYmd } from "@/lib/dates/ymd";
import { COUNT_TYPE_LABEL, DEADLINE_STATUSES, DEADLINE_STATUS_LABEL } from "@/modules/deadlines/schemas";
import { DeadlineCheckDrawer } from "@/modules/deadlines/check-drawer";
import { deadlineDue, DUE_BADGE, dueText, STATUS_TONE } from "@/modules/deadlines/tone";
import { can } from "@/server/context";
import { listDeadlines } from "@/server/services/deadline.service";
import { listActiveMembers } from "@/server/services/members";
import { requireTenant } from "@/server/session";
import { plural } from "@/lib/format/plural";

export const metadata: Metadata = { title: "Prazos" };

type SP = { status?: string; responsavel?: string; atrasados?: string; q?: string; pagina?: string; hoje?: string };

export default async function DeadlinesPage({ searchParams }: { searchParams: Promise<SP> }) {
  const { ctx } = await requireTenant();
  if (!can(ctx, "deadlines:read")) return <AccessDenied />;
  const sp = await searchParams;
  const status = (DEADLINE_STATUSES as readonly string[]).includes(sp.status ?? "") ? (sp.status as (typeof DEADLINE_STATUSES)[number]) : undefined;
  const responsibleId = sp.responsavel === "eu" ? ctx.userId : /^[0-9a-f-]{36}$/i.test(sp.responsavel ?? "") ? sp.responsavel : undefined;
  const overdue = sp.atrasados === "1";
  const q = sp.q?.trim().slice(0, 100) || undefined;
  // cartão "Prazos para hoje" do Resumo: só o dia atual
  const day = sp.hoje === "1" ? todayYmd(ctx.timezone) : undefined;
  const [result, members] = await Promise.all([listDeadlines(ctx, { q, status, responsibleId, overdue, from: day, to: day, page: Number(sp.pagina) || 1 }), listActiveMembers(ctx)]);
  const canWrite = can(ctx, "deadlines:write");
  const canValidate = can(ctx, "deadlines:validate");
  const drafts = result.items.filter((d) => d.status === "DRAFT").length;
  const dueStates = new Map(result.items.map((d) => [d.id, deadlineDue(dateToYmd(d.dueDate), d.status, ctx.timezone)]));
  const summaries = [
    { label: "Vencidos", count: [...dueStates.values()].filter((d) => d.state === "overdue").length, color: "text-danger" },
    { label: "Vencem hoje", count: [...dueStates.values()].filter((d) => d.state === "today").length, color: "text-warning" },
    { label: "Aguardam validação", count: drafts, color: "text-fg" },
  ];
  const filtered = Boolean(q || status || responsibleId || overdue || day);

  return (
    <div className="mx-auto max-w-7xl">
      <PageHeader
        title="Prazos"
        description="Acompanhe os vencimentos e a validação dos prazos do escritório."
        actions={
          <div className="flex flex-wrap gap-2">
            <Link href="/agenda" className={bv({ variant: "secondary" })}>Ver na agenda</Link>
            {canWrite ? (
              <Link href="/prazos/novo" className={buttonVariants({})}>
                <Plus className="h-4 w-4" aria-hidden /> Novo prazo
              </Link>
            ) : null}
          </div>
        }
      />
      <section aria-label="Prazos na lista atual" className="mb-5">
        <p className="mb-2 text-xs text-muted">Na lista atual{result.pages > 1 ? ` · página ${result.page} de ${result.pages}` : ""}</p>
        <div className="grid grid-cols-3 gap-2 sm:gap-3">
          {summaries.map((item) => <Card key={item.label} className="px-3 py-4 sm:px-5"><p className="min-h-8 text-[11px] font-medium text-muted sm:min-h-0 sm:text-xs">{item.label}</p><p className={`mt-2 text-2xl font-semibold tabular-nums tracking-tight sm:text-3xl ${item.count ? item.color : "text-muted"}`}>{item.count}</p></Card>)}
        </div>
      </section>
      <form method="get" className="mb-3 flex flex-wrap items-center gap-2" role="search" aria-label="Buscar prazos">
        <div className="relative min-w-48 flex-1">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted" aria-hidden />
          <Input name="q" defaultValue={q ?? ""} maxLength={100} aria-label="Buscar por prazo, processo ou cliente" placeholder="Prazo, processo ou cliente" className="pl-9" />
        </div>
        {status ? <input type="hidden" name="status" value={status} /> : null}
        {sp.responsavel ? <input type="hidden" name="responsavel" value={sp.responsavel} /> : null}
        {overdue ? <input type="hidden" name="atrasados" value="1" /> : null}
        <button type="submit" className={bv({ variant: "secondary" })}>Buscar</button>
        {q ? <Link href="/prazos" className={bv({ variant: "ghost" })}>Limpar busca</Link> : null}
      </form>
      <div className="mb-5"><FilterPanel label="Filtros de prazos" activeCount={[status, responsibleId, overdue].filter(Boolean).length}>
      <form method="get" className="grid items-end gap-3 sm:grid-cols-2 lg:grid-cols-[1fr_1fr_auto_auto_auto]" role="search" aria-label="Filtrar prazos">
        {q ? <input type="hidden" name="q" value={q} /> : null}
        <div>
          <label htmlFor="status" className="mb-1.5 block text-xs font-medium text-muted">Situação</label>
          <Select id="status" name="status" defaultValue={status ?? ""}>
            <option value="">Em aberto</option>
            {DEADLINE_STATUSES.map((s) => (
              <option key={s} value={s}>{DEADLINE_STATUS_LABEL[s]}</option>
            ))}
          </Select>
        </div>
        <div>
          <label htmlFor="responsavel" className="mb-1.5 block text-xs font-medium text-muted">Responsável</label>
          <Select id="responsavel" name="responsavel" defaultValue={sp.responsavel ?? ""}>
            <option value="">Todos os responsáveis</option>
            <option value="eu">Meus prazos</option>
            {members.map((m) => (
              <option key={m.id} value={m.id}>{m.name}</option>
            ))}
          </Select>
        </div>
        <label className="flex min-h-10 items-center gap-2 rounded-lg border border-border px-3 text-sm text-muted">
          <input type="checkbox" name="atrasados" value="1" defaultChecked={overdue} className="h-4 w-4 accent-primary" /> Só vencidos
        </label>
        <button type="submit" className={bv({ variant: "secondary" })}>Filtrar</button>
        {filtered ? <Link href="/prazos" className={bv({ variant: "ghost" })}>Limpar</Link> : null}
      </form>
      </FilterPanel></div>
      {drafts > 0 ? <div className="mb-4"><Alert tone="warning">{drafts} {plural(drafts, "prazo", "prazos")} nesta lista {plural(drafts, "aguarda", "aguardam")} validação por um profissional habilitado. {canValidate ? "Clique em “Conferir” na linha para revisar a contagem e validar." : "Abra o prazo para revisar a contagem."}</Alert></div> : null}

      {result.items.length === 0 ? (
        <Card className="p-10 text-center text-sm text-muted"><p>{filtered ? "Nenhum prazo encontrado com esses filtros." : "Nenhum prazo em aberto."}</p>{filtered ? <Link href="/prazos" className="mt-3 inline-block font-medium text-fg underline underline-offset-4">Limpar filtros</Link> : null}</Card>
      ) : (
        <Card className="overflow-x-auto">
          <table className="block w-full text-sm md:table">
            <caption className="sr-only">Lista de prazos</caption>
            <thead className="hidden bg-surface-2/60 md:table-header-group">
              <tr className="border-b border-border text-left text-xs text-muted">
                <th scope="col" className="px-4 py-2 font-medium">Data fatal</th>
                <th scope="col" className="px-3 py-2 font-medium">Prazo</th>
                <th scope="col" className="px-3 py-2 font-medium">Processo</th>
                <th scope="col" className="px-3 py-2 font-medium md:hidden lg:table-cell">Responsável</th>
                <th scope="col" className="px-3 py-2 font-medium">Situação</th>
              </tr>
            </thead>
            <tbody className="block md:table-row-group">
              {result.items.map((d) => {
                const due = dateToYmd(d.dueDate);
                const st = dueStates.get(d.id)!;
                return (
                  <tr key={d.id} className="block border-b border-border py-2 transition-colors last:border-0 hover:bg-surface-2/50 md:table-row md:py-0">
                    <td className="block px-4 py-1 whitespace-nowrap md:table-cell md:py-4">
                      <Badge tone={DUE_BADGE[st.state]}>{formatYmd(due)}</Badge>
                      {dueText(st.state, st.days) ? <p className="mt-0.5 text-[11px] text-muted">{dueText(st.state, st.days)}</p> : null}
                    </td>
                    <td className="block px-4 py-1 md:table-cell md:px-3 md:py-2.5">
                      <Link href={`/prazos/${d.id}`} className="font-medium hover:underline">{d.title}</Link>
                      {d.kind ? <p className="text-xs text-muted">{d.kind}</p> : null}
                      <p className="hidden text-xs text-muted md:block lg:hidden">{d.responsibleName ?? "Sem responsável"}</p>
                    </td>
                    <td className="block px-4 py-1 md:table-cell md:px-3 md:py-2.5"><Link href={`/processos/${d.case.id}`} className="hover:underline">{d.case.title}</Link></td>
                    <td className="block px-4 py-1 text-muted before:content-['Responsável:_'] md:hidden md:px-3 md:py-2.5 md:before:content-none lg:table-cell">{d.responsibleName ?? "—"}</td>
                    <td className="block px-4 py-1 md:table-cell md:px-3 md:py-2.5"><span className="inline-flex flex-wrap items-center gap-2"><Badge tone={STATUS_TONE[d.status]}>{DEADLINE_STATUS_LABEL[d.status]}</Badge>{canValidate && d.status === "DRAFT" ? <DeadlineCheckDrawer id={d.id} title={d.title} dueDate={due} caseTitle={d.case.title} note={d.calculationNote} counting={d.days && d.countType ? `${d.days} ${COUNT_TYPE_LABEL[d.countType].toLowerCase()}${d.startDate ? ` a partir de ${formatYmd(dateToYmd(d.startDate))}` : ""}` : null} /> : null}</span></td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </Card>
      )}
      {result.pages > 1 ? <Pagination basePath="/prazos" params={{ q, status, responsavel: sp.responsavel, atrasados: overdue ? "1" : undefined, hoje: day ? "1" : undefined }} page={result.page} pages={result.pages} total={result.total} noun={["prazo", "prazos"]} pageSize={300} /> : null}
    </div>
  );
}
