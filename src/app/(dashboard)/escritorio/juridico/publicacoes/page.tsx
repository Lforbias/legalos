import Link from "next/link";
import { Newspaper, Settings2 } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Card, CardBody, CardHeader } from "@/components/ui/card";
import { DepartmentHeader } from "@/components/evolution/department-header";
import { EmptyState } from "@/components/evolution/empty-state";
import { DEPARTMENTS } from "@/config/evolution-navigation";
import { formatDate, formatDateTime } from "@/lib/dates/format";
import { NOTICE_KIND_LABEL } from "@/modules/inbox/schemas";
import { PublicNoticeLink } from "@/modules/judicial/public-notice-link";
import { can } from "@/server/context";
import { listCases } from "@/server/services/case.service";
import { countCentralNotices, listPublicDjenNotices, type CentralFilter } from "@/server/services/public-judicial.service";
import { requireTenant } from "@/server/session";

type Search = { fonte?: string; ver?: string };
const sourceLabel = (item: { sourceSystem: string | null; courtCode: string | null }) => item.sourceSystem === "pje" || item.sourceSystem === "eproc" ? `${item.sourceSystem === "pje" ? "PJe" : "eproc"}${item.courtCode ? ` · ${item.courtCode}` : ""}` : item.sourceSystem === "djen" ? "DJEN" : item.sourceSystem === "astrea" ? "Astrea" : null;

export default async function PublicacoesPage({ searchParams }: { searchParams: Promise<Search> }) {
  const sp = await searchParams;
  const { ctx } = await requireTenant();
  const dept = DEPARTMENTS.juridico;
  if (!can(ctx, "cases:read")) {
    return <><DepartmentHeader icon={dept.icon} color={dept.color} title="Publicações e movimentações" description="Acompanhe as publicações públicas vinculadas aos processos do escritório." /><EmptyState icon={Newspaper} title="Sem acesso ao Jurídico" description="Seu perfil não tem permissão para acessar os processos e publicações." /></>;
  }

  const filter: CentralFilter = { ...(sp.fonte === "tribunais" || sp.fonte === "djen" ? { source: sp.fonte } : {}), pendingOnly: sp.ver !== "todas" };
  const [{ total, items }, counts] = await Promise.all([listPublicDjenNotices(ctx, 100, filter), countCentralNotices(ctx)]);
  const tab = (label: string, href: string, active: boolean, count?: number) => (
    <Link key={href} href={href} aria-current={active ? "page" : undefined} className={`inline-flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-sm ${active ? "border-primary bg-primary/10 font-medium text-primary-text" : "border-border hover:bg-surface-2"}`}>
      {label}{count !== undefined ? <span className="text-xs text-muted">{count}</span> : null}
    </Link>
  );
  const base = "/escritorio/juridico/publicacoes";
  const cases = can(ctx, "cases:write") ? await listCases(ctx, { board: true, acervo: "all" }).then((result) => result.items.map((item) => ({ id: item.id, title: item.title, number: item.number }))) : [];
  return (
    <>
      <DepartmentHeader
        icon={Newspaper}
        color={dept.color}
        title="Central Judicial"
        description="Caixa única: intimações lidas nos painéis do PJe e do eproc e publicações do DJEN por OAB, atualizadas automaticamente a cada 30 minutos. Andamentos aparecem na linha do tempo de cada processo."
        actions={can(ctx, "integrations:manage") ? <Link href="/integracoes" className="inline-flex items-center gap-2 rounded-lg border border-border px-3 py-2 text-sm hover:bg-surface-2"><Settings2 className="h-4 w-4" aria-hidden />Configurar fontes</Link> : undefined}
      />
      <nav aria-label="Filtros" className="mb-4 flex flex-wrap gap-2">
        {tab("Pendentes", base, !sp.fonte && sp.ver !== "todas", counts.pending)}
        {tab("Intimações dos tribunais", `${base}?fonte=tribunais`, sp.fonte === "tribunais" && sp.ver !== "todas", counts.tribunais)}
        {tab("Publicações do DJEN", `${base}?fonte=djen`, sp.fonte === "djen" && sp.ver !== "todas", counts.djen)}
        {tab("Todas, inclusive tratadas", `${base}?ver=todas`, sp.ver === "todas")}
      </nav>
      <Card>
        <CardHeader title="Intimações e publicações" description={`${total} ${filter.pendingOnly ? "pendente(s)" : "no total"}${filter.source === "tribunais" ? " dos tribunais" : filter.source === "djen" ? " do DJEN" : ""}`} />
        <CardBody>
          {items.length === 0 ? (
            <p className="text-sm text-muted">{filter.pendingOnly ? "Nada pendente por aqui." : "Nada capturado ainda."} Intimações chegam pelo robô do PJe e do eproc (ligue os tribunais em Fontes) e publicações pelo monitoramento por OAB em Integrações.</p>
          ) : (
            <ul className="divide-y divide-border">
              {items.map((item) => (
                <li key={item.id} className="space-y-2 py-4 first:pt-0 last:pb-0">
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div className="min-w-0">
                      <p className="font-medium">{item.title}</p>
                      <p className="mt-1 text-xs text-muted">{[item.court, item.caseNumber ? `Processo ${item.caseNumber}` : null, item.publishedAt ? `Publicada ${formatDate(item.publishedAt, ctx.timezone)}` : null, `Capturada ${formatDateTime(item.receivedAt, ctx.timezone)}`].filter(Boolean).join(" · ")}</p>
                    </div>
                  <div className="flex shrink-0 flex-wrap gap-1.5">
                    {sourceLabel(item) ? <Badge tone="neutral">{sourceLabel(item)}</Badge> : null}
                    <Badge tone={item.status === "PROCESSED" ? "success" : "info"}>{item.status === "PROCESSED" ? "Tratada" : NOTICE_KIND_LABEL[item.kind]}</Badge>
                  </div>
                  </div>
                  <details className="rounded-lg border border-border bg-surface-2 px-3 py-2">
                    <summary className="cursor-pointer text-sm">{item.sourceSystem === "pje" || item.sourceSystem === "eproc" ? "Ver detalhes da intimação" : "Ler publicação"}</summary>
                    <p className="mt-2 whitespace-pre-wrap text-sm text-muted">{item.content}{item.contentTruncated ? "\n\n[Texto exibido parcialmente]" : ""}</p>
                  </details>
                  {item.case ? <Link className="text-sm font-medium text-primary-text hover:underline" href={`/processos/${item.case.id}?aba=publicacoes`}>Abrir processo: {item.case.title}</Link> : <p className="text-xs text-muted">Ainda sem processo vinculado</p>}
                  {can(ctx, "cases:write") && item.status !== "PROCESSED" && item.status !== "DISCARDED" ? <PublicNoticeLink noticeId={item.id} cases={cases} linkEnabled={!item.case} processEnabled /> : null}
                </li>
              ))}
            </ul>
          )}
          {total > items.length ? <p className="mt-4 text-xs text-muted">Exibindo as {items.length} mais recentes.</p> : null}
        </CardBody>
      </Card>
    </>
  );
}
