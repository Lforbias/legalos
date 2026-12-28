import type { Metadata } from "next";
import Link from "next/link";
import { LayoutGrid, Lock, Plus, Rows3, Search } from "lucide-react";
import { AccessDenied } from "@/components/layout/access-denied";
import { AutoSubmitForm } from "@/components/forms/auto-submit-form";
import { MobileFilters } from "@/components/layout/mobile-filters";
import { PageHeader } from "@/components/layout/page-header";
import { Badge } from "@/components/ui/badge";
import { buttonVariants } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Field, Input, Select } from "@/components/ui/form";
import { Pagination } from "@/components/ui/pagination";
import { SortHeader } from "@/components/ui/sort-header";
import { isYmd } from "@/lib/dates/ymd";
import { cn } from "@/lib/utils";
import { formatMoneyBR } from "@/lib/validation/money";
import { CASE_AREAS, CASE_NATURE_LABEL, CASE_NATURES, CASE_STATUS_LABEL, CASE_STATUSES, PRE_STAGE_LABEL, type PreStage } from "@/modules/cases/schemas";
import { StatusControl } from "@/modules/cases/case-panels";
import { exportQuery } from "@/modules/export/export-links";
import { CaseActionsMenu } from "@/modules/cases/case-actions-menu";
import { formatDate } from "@/lib/dates/format";
import { CourtLinkBadge } from "@/modules/cases/case-court-menu";
import { lastCourtMovements } from "@/server/services/case-monitoring.service";
import { can } from "@/server/context";
import { CASE_PAGE_SIZES, listAssignableMembers, listCaseDepartments, listCases } from "@/server/services/case.service";
import { requireTenant } from "@/server/session";

export const metadata: Metadata = { title: "Processos e casos" };

type SP = { ordem?: string; q?: string; natureza?: string; departamento?: string; status?: string; area?: string; responsavel?: string; membro?: string; parados?: string; movde?: string; movate?: string; semde?: string; semate?: string; visao?: string; acervo?: string; pagina?: string; tamanho?: string };

const TONE = { ACTIVE: "success", SUSPENDED: "warning", ARCHIVED: "neutral", CLOSED: "neutral" } as const;

export default async function CasesPage({ searchParams }: { searchParams: Promise<SP> }) {
  const { ctx } = await requireTenant();
  if (!can(ctx, "cases:read")) return <AccessDenied />;
  const sp = await searchParams;
  const board = sp.visao === "quadro";
  const status = (CASE_STATUSES as readonly string[]).includes(sp.status ?? "") ? (sp.status as (typeof CASE_STATUSES)[number]) : undefined;
  const area = (CASE_AREAS as readonly string[]).includes(sp.area ?? "") ? sp.area : undefined;
  const responsibleId = sp.responsavel === "nenhum" || /^[0-9a-f-]{36}$/i.test(sp.responsavel ?? "") ? sp.responsavel : undefined;
  const nature = CASE_NATURES.find(n => n === sp.natureza);
  const departmentId = /^[0-9a-f-]{36}$/i.test(sp.departamento ?? "") ? sp.departamento : undefined;
  const page = Math.max(1, Number.parseInt(sp.pagina ?? "1", 10) || 1);
  const order = (["titulo", "-titulo", "valor", "-valor"] as const).find((o) => o === sp.ordem);
  const pageSize = CASE_PAGE_SIZES.find((n) => String(n) === sp.tamanho);
  const acervo = sp.acervo === "1" ? "only" : sp.acervo === "todos" ? "all" : undefined;
  const memberId = /^[0-9a-f-]{36}$/i.test(sp.membro ?? "") ? sp.membro : undefined;
  const idleDays = Math.min(365, Number.parseInt(sp.parados ?? "", 10) || 0) || undefined;
  const date = (v?: string) => (v && isYmd(v) ? v : undefined);
  const movement = { movde: date(sp.movde), movate: date(sp.movate), semde: date(sp.semde), semate: date(sp.semate) };
  const moving = Object.values(movement).some(Boolean);
  const [result, members, departments] = await Promise.all([
    listCases(ctx, { order, q: sp.q, status, area, nature, departmentId, responsibleId, memberId, idleDays, page, pageSize, board, acervo, movedFrom: movement.movde, movedTo: movement.movate, stillFrom: movement.semde, stillTo: movement.semate }),
    listAssignableMembers(ctx),
    listCaseDepartments(ctx),
  ]);
  const canWrite = can(ctx, "cases:write");
  const listParams = { q: sp.q, status, area, natureza: nature, departamento: departmentId, responsavel: responsibleId, membro: memberId, parados: idleDays ? String(idleDays) : undefined, ...movement, acervo: sp.acervo, tamanho: pageSize ? String(pageSize) : undefined };
  const lastMov = board ? new Map<string, Date>() : await lastCourtMovements(ctx, result.items.map((c) => c.id));
  const filtered = Boolean(sp.q || status || area || nature || departmentId || responsibleId || memberId || idleDays || acervo || moving);
  const viewHref = (v: "tabela" | "quadro", ac: boolean = Boolean(acervo)) => {
    const q = new URLSearchParams();
    for (const [k, val] of Object.entries({ q: sp.q, status, area, natureza: nature, departamento: departmentId, responsavel: responsibleId, acervo: ac ? "1" : undefined, ...movement })) if (val) q.set(k, val);
    if (v === "quadro") q.set("visao", "quadro");
    const qs = q.toString();
    return qs ? `/processos?${qs}` : "/processos";
  };

  return (
    <div className="mx-auto max-w-7xl">
      <PageHeader
        title="Processos e casos"
        description="Casos pré-processuais, administrativos e processos judiciais, organizados por departamento. O sigilo continua valendo para cada cadastro."
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <CaseActionsMenu canWrite={canWrite} total={result.total} exportFilters={filtered ? exportQuery({ q: sp.q, status, area, natureza: nature, departamento: departmentId, responsavel: responsibleId, membro: memberId, parados: idleDays ? String(idleDays) : undefined, acervo: sp.acervo, ...movement }) : ""} />
            <Link href="/processos/passagens" className={buttonVariants({ variant: "ghost" })}>Casos para aceitar</Link>
            {can(ctx, "organization:manage") ? <Link href="/processos/departamentos" className={buttonVariants({ variant: "ghost" })}>Departamentos</Link> : null}
            <div className="inline-flex rounded-md border border-border p-0.5" role="group" aria-label="Modo de visualização">
              <Link href={viewHref("tabela")} aria-current={!board ? "page" : undefined} className={cn("flex h-8 items-center gap-1.5 rounded px-2.5 text-xs", !board ? "bg-surface-3 font-medium" : "text-muted hover:text-fg")}>
                <Rows3 className="h-3.5 w-3.5" aria-hidden /> Tabela
              </Link>
              <Link href={viewHref("quadro")} aria-current={board ? "page" : undefined} className={cn("flex h-8 items-center gap-1.5 rounded px-2.5 text-xs", board ? "bg-surface-3 font-medium" : "text-muted hover:text-fg")}>
                <LayoutGrid className="h-3.5 w-3.5" aria-hidden /> Quadro
              </Link>
            </div>
            {canWrite ? (
              <Link href="/processos/novo" className={buttonVariants({})}>
                <Plus className="h-4 w-4" aria-hidden /> Novo caso ou processo
              </Link>
            ) : null}
          </div>
        }
      />

      <AutoSubmitForm method="get" className="mb-4 flex flex-wrap items-end gap-2" role="search" aria-label="Filtrar processos">
        {board ? <input type="hidden" name="visao" value="quadro" /> : null}
        {pageSize ? <input type="hidden" name="tamanho" value={pageSize} /> : null}
        {acervo ? <input type="hidden" name="acervo" value="1" /> : null}
        <div className="min-w-52 flex-1">
          <label htmlFor="q" className="mb-1 block text-xs font-medium text-muted">
            Buscar por número, título ou parte
          </label>
          <div className="relative">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted" aria-hidden />
            <Input id="q" name="q" defaultValue={sp.q ?? ""} placeholder="Número, título, parte ou cliente" className="pl-9" />
          </div>
        </div>
        <button type="submit" className={buttonVariants({ variant: "secondary" })}>Filtrar</button>
        <MobileFilters activeCount={[nature, departmentId, status, area, responsibleId, acervo, moving || idleDays].filter(Boolean).length}>
        <div className="sm:w-48">
          <label htmlFor="status" className="mb-1 block text-xs font-medium text-muted">Situação</label>
          <Select id="status" name="status" defaultValue={status ?? ""}>
            <option value="">Todas as situações</option>
            {CASE_STATUSES.map((s) => (
              <option key={s} value={s}>{CASE_STATUS_LABEL[s]}</option>
            ))}
          </Select>
        </div>
        <div className="sm:w-56">
          <label htmlFor="responsavel" className="mb-1 block text-xs font-medium text-muted">Responsável</label>
          <Select id="responsavel" name="responsavel" defaultValue={responsibleId ?? ""}>
            <option value="">Todos os responsáveis</option>
            <option value="nenhum">Sem responsável</option>
            {members.map((m) => (
              <option key={m.id} value={m.id}>{m.name}</option>
            ))}
          </Select>
        </div>
        <div className="flex items-center gap-3 text-xs text-muted">
          <span>Carteira:</span>
          <Link href={viewHref(board ? "quadro" : "tabela", false)} aria-current={!acervo ? "page" : undefined} className={!acervo ? "font-medium text-fg" : "hover:text-fg"}>Ativa</Link>
          <Link href={viewHref(board ? "quadro" : "tabela", true)} aria-current={acervo ? "page" : undefined} className={acervo ? "font-medium text-fg" : "hover:text-fg"} data-testid="acervo-link">Acervo</Link>
        </div>
        <details className="open:basis-full" open={Boolean(nature || departmentId || area || moving || idleDays)}>
          <summary className="cursor-pointer text-sm font-medium">Mais filtros</summary>
          <div className="mt-2 grid gap-2 sm:grid-cols-3">
            <div>
              <label htmlFor="natureza" className="mb-1 block text-xs font-medium text-muted">Natureza</label>
              <Select id="natureza" name="natureza" defaultValue={nature ?? ""}>
                <option value="">Casos e processos — todas as naturezas</option>
                {CASE_NATURES.map(n => <option key={n} value={n}>{CASE_NATURE_LABEL[n]}</option>)}
              </Select>
            </div>
            <div>
              <label htmlFor="departamento" className="mb-1 block text-xs font-medium text-muted">Departamento</label>
              <Select id="departamento" name="departamento" defaultValue={departmentId ?? ""}>
                <option value="">Todos os departamentos</option>
                {departments.map(d => <option key={d.id} value={d.id}>{d.name}</option>)}
              </Select>
            </div>
            <div>
              <label htmlFor="area" className="mb-1 block text-xs font-medium text-muted">Área</label>
              <Select id="area" name="area" defaultValue={area ?? ""}>
                <option value="">Todas as áreas</option>
                {CASE_AREAS.map((a) => (
                  <option key={a} value={a}>{a}</option>
                ))}
              </Select>
            </div>
          </div>
          <p className="mb-1 mt-3 text-xs font-medium text-muted">Última movimentação</p>
          <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-5">
            <Field label="Última movimentação de" htmlFor="movde"><Input id="movde" name="movde" type="date" defaultValue={movement.movde ?? ""} /></Field>
            <Field label="até" htmlFor="movate"><Input id="movate" name="movate" type="date" defaultValue={movement.movate ?? ""} /></Field>
            <Field label="Sem andamento de" htmlFor="semde"><Input id="semde" name="semde" type="date" defaultValue={movement.semde ?? ""} /></Field>
            <Field label="até" htmlFor="semate"><Input id="semate" name="semate" type="date" defaultValue={movement.semate ?? ""} /></Field>
            <Field label="Parados há" htmlFor="parados">
              <Select id="parados" name="parados" defaultValue={idleDays ? String(idleDays) : ""}>
                <option value="">—</option>
                {[...new Set([30, 60, 90, ...(idleDays ? [idleDays] : [])])].sort((a, b) => a - b).map((n) => <option key={n} value={n}>{n} dias</option>)}
              </Select>
            </Field>
          </div>
        </details>
        {filtered ? <Link href={board ? "/processos?visao=quadro" : "/processos"} className={buttonVariants({ variant: "ghost" })}>Limpar filtros</Link> : null}
        </MobileFilters>
      </AutoSubmitForm>

      {result.items.length === 0 ? (
        <Card className="p-10 text-center text-sm text-muted">
          {filtered ? "Nenhum processo encontrado com esses filtros." : "Nenhum caso ou processo cadastrado ainda."}
          {canWrite && !filtered ? (
            <div className="mt-3">
              <Link href="/processos/novo" className={buttonVariants({ variant: "secondary" })}>Cadastrar o primeiro caso</Link>
            </div>
          ) : null}
        </Card>
      ) : board ? (
        <>
          {result.truncated ? <p className="mb-2 text-xs text-warning">Mostrando os 200 processos mais recentemente atualizados. Use os filtros para refinar.</p> : null}
          <div className="grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-4">
            {CASE_STATUSES.map((s) => {
              const col = result.items.filter((c) => c.status === s);
              return (
                <section key={s} aria-label={CASE_STATUS_LABEL[s]} className="rounded-lg border border-border bg-surface-2/40 p-2">
                  <h2 className="mb-2 flex items-center justify-between px-1 text-xs font-semibold">
                    {CASE_STATUS_LABEL[s]} <span className="rounded-full bg-surface-3 px-1.5 text-[11px] text-muted">{col.length}</span>
                  </h2>
                  <div className="space-y-2">
                    {col.map((c) => (
                      <article key={c.id} className="rounded-md border border-border bg-surface p-2.5">
                        <Link href={`/processos/${c.id}`} className="block text-sm font-medium hover:underline">
                          {c.confidential ? <Lock className="mr-1 inline h-3 w-3 text-warning" aria-label="Sigiloso" /> : null}
                          {c.title}
                        </Link>
                        <p className="mt-0.5 text-xs text-muted">{CASE_NATURE_LABEL[c.nature as keyof typeof CASE_NATURE_LABEL]}{c.nature === "CASE" && c.preStage ? ` · ${PRE_STAGE_LABEL[c.preStage as PreStage]}` : ""} · {c.number ?? c.legacyNumber ?? "Sem número"}</p>
                        <p className="mt-1 truncate text-xs text-muted">{c.parties.map((p) => p.client?.name ?? p.name).join(", ") || "Sem cliente vinculado"}</p>
                        <div className="mt-2 flex items-center justify-between gap-2">
                          <span className="truncate text-[11px] text-muted">{c.responsible?.name ?? "Sem responsável"}</span>
                          <StatusControl caseId={c.id} status={c.status} canWrite={canWrite} />
                        </div>
                      </article>
                    ))}
                    {col.length === 0 ? <p className="px-1 py-3 text-xs text-muted">Nenhum processo.</p> : null}
                  </div>
                </section>
              );
            })}
          </div>
        </>
      ) : (
        <>
          <Card className="overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <caption className="sr-only">Lista de processos</caption>
                <thead className="border-b border-border bg-surface-2/60 text-left text-xs text-muted">
                  <tr>
                    <SortHeader basePath="/processos" params={listParams} current={order} field="titulo" label="Processo" className="px-4 py-2 font-medium" />
                    <th scope="col" className="hidden px-4 py-2 font-medium md:table-cell">Cliente(s)</th>
                    <th scope="col" className="hidden px-4 py-2 font-medium lg:table-cell">Departamento / área / órgão</th>
                    <th scope="col" className="hidden px-4 py-2 font-medium lg:table-cell">Responsável</th>
                    <th scope="col" className="hidden px-4 py-2 font-medium sm:table-cell">Últ. do tribunal{result.items.some((c) => lastMov.has(c.id)) ? null : <span className="block font-normal">sem andamento</span>}</th>
                    <th scope="col" className="px-4 py-2 font-medium">Situação</th>
                    <SortHeader basePath="/processos" params={listParams} current={order} field="valor" first="desc" label="Valor da causa" className="hidden px-4 py-2 text-right font-medium xl:table-cell" />
                  </tr>
                </thead>
                <tbody className="divide-y divide-border">
                  {result.items.map((c) => (
                    <tr key={c.id} className="hover:bg-surface-2/40">
                      <td className="px-4 py-2.5">
                        <Link href={`/processos/${c.id}`} className="font-medium hover:underline">
                          {c.confidential ? <Lock className="mr-1 inline h-3.5 w-3.5 text-warning" aria-label="Sigiloso" /> : null}
                          {c.title}
                        </Link>
                        <p className="text-xs tabular-nums text-muted">{CASE_NATURE_LABEL[c.nature as keyof typeof CASE_NATURE_LABEL]}{c.nature === "CASE" && c.preStage ? ` · ${PRE_STAGE_LABEL[c.preStage as PreStage]}` : ""} · {c.number ?? c.legacyNumber ?? "Sem número"}</p>
                      </td>
                      <td className="hidden px-4 py-2.5 text-xs text-muted md:table-cell">{c.parties.map((p) => p.client?.name ?? p.name).join(", ") || "—"}</td>
                      <td className="hidden px-4 py-2.5 text-xs text-muted lg:table-cell">
                        {c.department?.name ? <p>{c.department.name}</p> : null}
                        <p>{[c.area, c.court].filter(Boolean).join(" · ") || "Sem área jurídica"}</p>
                      </td>
                      <td className="hidden px-4 py-2.5 text-xs text-muted lg:table-cell">{c.responsible?.name ?? "—"}</td>
                      <td className="hidden whitespace-nowrap px-4 py-2.5 text-xs tabular-nums text-muted sm:table-cell">
                        <span className="inline-flex flex-col items-start gap-0.5">{c.number ? <CourtLinkBadge monitoring={c.courtMonitoring} /> : null}{lastMov.has(c.id) ? formatDate(lastMov.get(c.id)!, ctx.timezone) : <span className="sr-only">sem andamento</span>}</span>
                      </td>
                      <td className="whitespace-nowrap px-4 py-2.5">
                        <Badge tone={TONE[c.status]}>{CASE_STATUS_LABEL[c.status]}</Badge>
                      </td>
                      <td className="hidden whitespace-nowrap px-4 py-2.5 text-right tabular-nums text-muted xl:table-cell">{c.claimValue ? formatMoneyBR(c.claimValue.toString()) : "—"}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </Card>
          <Pagination basePath="/processos" noun={["processo", "processos"]} params={{ ...listParams, ordem: order }} page={result.page} pages={result.pages} total={result.total} pageSize={result.pageSize} pageSizes={CASE_PAGE_SIZES} />
        </>
      )}
    </div>
  );
}
