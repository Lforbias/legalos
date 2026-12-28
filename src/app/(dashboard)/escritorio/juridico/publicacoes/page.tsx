import Link from "next/link";
import { clockWatch } from "@/server/services/notice-clock.service";
import { ClockStrip } from "@/modules/judicial/notice-clock-ui";
import { AlertTriangle, Download, Newspaper, Search, Settings2 } from "lucide-react";
import { Card, CardBody } from "@/components/ui/card";
import { Pagination } from "@/components/ui/pagination";
import { DepartmentHeader } from "@/components/evolution/department-header";
import { EmptyState } from "@/components/evolution/empty-state";
import { DEPARTMENTS } from "@/config/evolution-navigation";
import { NOTICE_KIND_LABEL } from "@/modules/inbox/schemas";
import { CentralList, PrintButton, type CentralRow } from "@/modules/judicial/central-list";
import { NoticeFollowupCard } from "@/modules/judicial/notice-followup-ui";
import { noticeFollowup } from "@/server/services/notice-followup.service";
import { can } from "@/server/context";
import { listCases } from "@/server/services/case.service";
import { centralCaptureAlerts, centralFilterOptions, centralScoreboard, listCentral, parseCentralQuery, type CentralItem } from "@/server/services/central-judicial.service";
import { requireTenant } from "@/server/session";
import { plural } from "@/lib/format/plural";
import type { Metadata } from "next";
import { IntimacoesTabs } from "@/modules/intimacoes/tabs";

const BASE = "/escritorio/juridico/publicacoes";
const withCourt = (name: string, it: CentralItem) => `${name}${it.courtCode ? ` · ${it.courtCode}` : ""}`;
const sourceLabel = (it: CentralItem) =>
  it.sourceSystem === "pje" ? withCourt("PJe", it) : it.sourceSystem === "eproc" ? withCourt("eproc", it) : it.sourceSystem === "djen" ? withCourt("DJEN", it) : it.sourceSystem === "astrea" ? withCourt("Astrea", it) : it.courtCode ?? "—";
const shortDay = (ymd: string) => ["dom", "seg", "ter", "qua", "qui", "sex", "sáb"][new Date(`${ymd}T12:00:00Z`).getUTCDay()];

export const metadata: Metadata = { title: "Publicações" };

export default async function PublicacoesPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const sp = await searchParams;
  const { ctx } = await requireTenant();
  const dept = DEPARTMENTS.juridico;
  if (!can(ctx, "cases:read")) {
    return <><DepartmentHeader icon={dept.icon} color={dept.color} title="Publicações e movimentações" description="Acompanhe as publicações públicas vinculadas aos processos do escritório." /><EmptyState icon={Newspaper} title="Sem acesso ao Jurídico" description="Seu perfil não tem permissão para acessar os processos e publicações." /></>;
  }

  const query = parseCentralQuery(sp);
  const canWrite = can(ctx, "cases:write");
  // quem edita processos já pode cadastrar monitoramento do DJEN em Integrações, mesmo sem o item no menu
  const canDjen = canWrite || can(ctx, "integrations:manage");
  const [list, score, alerts, watch, options, cases, followup] = await Promise.all([
    listCentral(ctx, query),
    centralScoreboard(ctx),
    centralCaptureAlerts(ctx),
    clockWatch(ctx),
    centralFilterOptions(ctx),
    canWrite ? listCases(ctx, { board: true, acervo: "all" }).then((r) => r.items.map((i) => ({ id: i.id, title: i.title, number: i.number }))) : Promise.resolve([]),
    noticeFollowup(ctx),
  ]);
  const params: Record<string, string | undefined> = { q: query.q, status: query.status === "pendente" ? undefined : query.status, tipo: query.tipo, vinculada: query.vinculada, atribuida: query.atribuida, tribunal: query.tribunal, responsavel: query.responsavel, de: query.de, ate: query.ate };
  const href = (over: Record<string, string | undefined>) => {
    const s = new URLSearchParams();
    for (const [k, v] of Object.entries({ ...params, ...over })) if (v) s.set(k, v);
    const qs = s.toString();
    return qs ? `${BASE}?${qs}` : BASE;
  };
  const exportHref = (() => { const s = new URLSearchParams(); for (const [k, v] of Object.entries(params)) if (v) s.set(k, v); if (query.status) s.set("status", query.status); return `${BASE}/planilha?${s}`; })();
  // sem o Diário, "0" não quer dizer que não há publicação: o aviso vai no topo e os zeros viram "—"
  const noOab = alerts.some((a) => a.noOab);
  const djenDown = alerts.filter((a) => a.kind === "djen");
  const robotDown = alerts.filter((a) => a.kind !== "djen");
  const count = (v: number) => (noOab && !v ? "—" : v);
  const maxWeek = Math.max(1, ...score.week.map((d) => d.received));
  const rows: CentralRow[] = list.items.map((it) => ({ ...it, kindLabel: NOTICE_KIND_LABEL[it.kind], sourceLabel: sourceLabel(it) }));
  const statusTab = (label: string, value: string, total?: number) => {
    const active = (query.status ?? "pendente") === value;
    return <Link key={value} href={href({ status: value === "pendente" ? undefined : value, pagina: undefined })} aria-current={active ? "page" : undefined} className={`inline-flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-sm ${active ? "border-primary bg-primary/10 font-medium text-primary-text" : "border-border hover:bg-surface-2"}`}>{label}{total !== undefined ? <span className="text-xs text-muted">{count(total)}</span> : null}</Link>;
  };
  const field = "rounded-lg border border-border bg-surface px-3 py-2 text-sm";

  return (
    <>
      <IntimacoesTabs ctx={ctx} current="publicacoes" />
      <DepartmentHeader
        icon={Newspaper}
        color={dept.color}
        title="Publicações"
        description="Publicações dos diários (DJEN por OAB) e intimações lidas nos painéis do PJe e do eproc, num só lugar. A consulta ao DJEN roda sozinha a cada 30 minutos."
        actions={<>{canWrite ? <Link href={`${BASE}/minha-oab`} className="inline-flex items-center gap-2 rounded-lg border border-border px-3 py-2 text-sm hover:bg-surface-2"><Search className="h-4 w-4" aria-hidden />Buscar pela OAB</Link> : null}{can(ctx, "integrations:manage") && !noOab ? <Link href="/integracoes" className="inline-flex items-center gap-2 rounded-lg border border-border px-3 py-2 text-sm hover:bg-surface-2"><Settings2 className="h-4 w-4" aria-hidden />Configurar fontes</Link> : null}</>}
      />

      {djenDown.length ? (
        <div role="alert" className="mb-4 rounded-lg border border-danger/40 bg-danger-bg p-3">
          <p className="flex items-center gap-2 text-sm font-medium text-danger"><AlertTriangle className="h-4 w-4" aria-hidden />Atenção: o Diário (DJEN) não está sendo consultado. Publicações podem estar faltando.</p>
          <ul className="mt-2 space-y-1 text-sm">
            {djenDown.map((a) => <li key={a.title}><span className="font-medium">{a.title}.</span> <span className="text-muted">{a.detail}</span></li>)}
          </ul>
          {canDjen ? <Link href="/integracoes" className="mt-2 inline-flex h-9 items-center rounded-lg bg-primary px-3.5 text-sm font-medium text-primary-fg hover:bg-primary-hover">{noOab ? "Cadastrar OAB" : "Ver o monitoramento"}</Link> : <p className="mt-2 text-sm">Peça a quem administra o escritório para {noOab ? "cadastrar a OAB" : "conferir o monitoramento"}.</p>}
        </div>
      ) : null}


      <NoticeFollowupCard data={followup} noOab={noOab} />

      {/* os quadros e o gráfico ficam recolhidos, para as publicações aparecerem sem rolar a tela */}
      <details className="mb-4" data-testid="pub-numeros">
        <summary className="cursor-pointer text-sm font-medium text-primary-text">Ver números</summary>
        <section aria-label="Placar do dia" className="mt-3 grid gap-3 md:grid-cols-[repeat(4,minmax(0,1fr))_minmax(0,1.6fr)]">
          {[
            { label: "Não tratadas de hoje", value: score.pendingToday, tone: "text-warning" },
            { label: "Tratadas hoje", value: score.processedToday, tone: "text-success" },
            { label: "Descartadas hoje", value: score.discardedToday, tone: "text-muted" },
            { label: "Não tratadas no total", value: score.pendingTotal, tone: "text-fg" },
          ].map((k) => (
            <Card key={k.label}><CardBody><p className="text-xs text-muted">{k.label}</p><p className={`mt-1 text-2xl font-semibold tabular-nums ${k.tone}`}>{count(k.value)}</p></CardBody></Card>
          ))}
          <Card>
            <CardBody>
              <p className="text-xs text-muted">Recebidas nos últimos 7 dias</p>
              <div className="mt-2 flex h-[4.5rem] items-end gap-1.5" role="img" aria-label={score.week.map((d) => `${shortDay(d.day)}: ${d.received} ${plural(d.received, "recebida", "recebidas")}, ${d.pending} sem tratar`).join("; ")}>
                {score.week.map((d) => (
                  <div key={d.day} className="flex flex-1 flex-col items-center gap-1" title={`${d.day.slice(8, 10)}/${d.day.slice(5, 7)}: ${d.received} ${plural(d.received, "recebida", "recebidas")}, ${d.pending} sem tratar`}>
                    <span className="text-xs font-semibold tabular-nums text-warning" data-testid="pub-semana-pendentes">{d.pending}</span>
                    <div className="flex w-full flex-col justify-end overflow-hidden rounded-sm bg-surface-2" style={{ height: `${Math.max(4, Math.round((d.received / maxWeek) * 40))}px` }}>
                      <div className="w-full bg-warning/70" style={{ height: d.received ? `${Math.round((d.pending / d.received) * 100)}%` : "0%" }} />
                      {d.received ? <div className="w-full flex-1 bg-success/60" /> : null}
                    </div>
                    <span className="text-xs text-muted">{shortDay(d.day)}</span>
                  </div>
                ))}
              </div>
              <p className="mt-1 text-[13px] text-muted"><span className="text-warning">■</span> sem tratar (número acima) · <span className="text-success">■</span> tratadas ou descartadas</p>
            </CardBody>
          </Card>
        </section>
      </details>

      <ClockStrip data={watch} />

      {robotDown.length ? (
        <div role="alert" className="mb-4 rounded-lg border border-warning/40 bg-warning-bg p-3">
          <p className="flex items-center gap-2 text-sm font-medium text-warning"><AlertTriangle className="h-4 w-4" aria-hidden />Atenção: o robô não está capturando em alguns tribunais.</p>
          {djenDown.length ? null : <p className="mt-1 text-xs text-muted">As publicações do Diário (DJEN) continuam chegando normalmente. O que falta nestes tribunais são os andamentos e os expedientes que o robô traz do PJe.</p>}
          <ul className="mt-2 space-y-1 text-sm">
            {robotDown.map((a) => <li key={a.title}><span className="font-medium">{a.title}.</span> <span className="text-muted">{a.detail}</span></li>)}
          </ul>
          {can(ctx, "integrations:manage") ? <Link href="/escritorio/juridico/fontes" className="mt-2 inline-block text-sm font-medium text-primary-text hover:underline">Ver fontes e conexões</Link> : <p className="mt-2 text-sm">Quem resolve é a pessoa que administra o escritório, em Fontes e conexões.</p>}
        </div>
      ) : null}

      <nav aria-label="Status" className="mb-3 flex flex-wrap gap-2">
        {statusTab("Não tratadas", "pendente", score.pendingTotal)}
        {statusTab("Distribuídas", "distribuida")}
        {statusTab("Tratadas", "tratada")}
        {statusTab("Descartadas", "descartada")}
        {statusTab("Todas", "todas")}
      </nav>

      <form method="get" action={BASE} className="mb-4 grid gap-2 rounded-lg border border-border p-3 md:grid-cols-4 print:hidden">
        {query.status && query.status !== "pendente" ? <input type="hidden" name="status" value={query.status} /> : null}
        {query.atribuida ? <input type="hidden" name="atribuida" value={query.atribuida} /> : null}
        <label className="md:col-span-2"><span className="sr-only">Buscar</span>
          <span className="relative block"><Search className="pointer-events-none absolute left-3 top-2.5 h-4 w-4 text-muted" aria-hidden /><input name="q" defaultValue={query.q} placeholder="Buscar por número do processo, cliente, órgão ou texto" className={`${field} w-full pl-9`} /></span>
        </label>
        <select name="tipo" defaultValue={query.tipo ?? ""} aria-label="Tipo" className={field}>
          <option value="">Diários e intimações</option>
          <option value="diario">Só diários oficiais</option>
          <option value="intimacao">Só intimações eletrônicas</option>
        </select>
        <select name="vinculada" defaultValue={query.vinculada ?? ""} aria-label="Vínculo com processo" className={field}>
          <option value="">Com e sem processo</option>
          <option value="sim">Vinculadas a processo</option>
          <option value="nao">Sem processo vinculado</option>
        </select>
        <select name="tribunal" defaultValue={query.tribunal ?? ""} aria-label="Tribunal" className={field}>
          <option value="">Todos os tribunais</option>
          {options.tribunais.map((t) => <option key={t} value={t}>{t}</option>)}
        </select>
        <select name="responsavel" defaultValue={query.responsavel ?? ""} aria-label="Responsável" className={field}>
          <option value="">Todos os responsáveis</option>
          {options.responsaveis.map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}
        </select>
        <label className="flex items-center gap-2 text-sm text-muted">De <input type="date" name="de" defaultValue={query.de} className={`${field} flex-1`} /></label>
        <label className="flex items-center gap-2 text-sm text-muted">Até <input type="date" name="ate" defaultValue={query.ate} className={`${field} flex-1`} /></label>
        <div className="flex flex-wrap items-center gap-2 md:col-span-4">
          <button type="submit" className="inline-flex h-9 items-center rounded-lg border border-border bg-surface px-3.5 text-sm font-medium hover:bg-surface-2">Filtrar</button>
          <Link href={query.status && query.status !== "pendente" ? `${BASE}?status=${query.status}` : BASE} className="text-sm text-muted hover:underline">Limpar filtros</Link>
          <span className="ml-auto flex gap-2">
            <a href={exportHref} className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-border px-3 text-sm hover:bg-surface-2"><Download className="h-4 w-4" aria-hidden />Excel</a>
            <PrintButton />
          </span>
        </div>
      </form>

      <Card>
        <CardBody>
          <p className="mb-3 text-sm text-muted">{list.total} {plural(list.total, "publicação encontrada", "publicações encontradas")}</p>
          {list.items.length === 0 ? (
            <p className="text-sm text-muted">{query.status === "pendente" ? "Nenhuma publicação sem tratar com esses filtros." : "Nada encontrado com esses filtros."} As publicações chegam pelo monitoramento de OAB no DJEN (Integrações) e as intimações pelo robô dos tribunais (Fontes e conexões).</p>
          ) : (
            <CentralList rows={rows} canWrite={canWrite} cases={cases} />
          )}
          {list.pages > 1 ? <Pagination basePath={BASE} params={params} page={list.page} pages={list.pages} total={list.total} /> : null}
        </CardBody>
      </Card>
    </>
  );
}
