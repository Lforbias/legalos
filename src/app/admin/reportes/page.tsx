import { suggestTriage } from "@/lib/admin/wave10";
import type { Metadata } from "next";
import Link from "next/link";
import { ReportToArticle } from "@/modules/platform/wave9-controls";
import { PageHeader } from "@/components/layout/page-header";
import { Badge } from "@/components/ui/badge";
import { buttonVariants } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input, Select } from "@/components/ui/form";
import { formatDateTime } from "@/lib/dates/format";
import { uuidSchema } from "@/lib/validation/common";
import { Kpi } from "@/modules/platform/admin-ui";
import { CannedReplies, ToProposalButton } from "@/modules/platform/tools-controls";
import { listCannedReplies } from "@/server/services/platform-tools.service";
import { FeedbackStatusControl } from "@/modules/feedback/admin-controls";
import { FEEDBACK_KIND_LABEL, FEEDBACK_KINDS, FEEDBACK_STATUS_LABEL, FEEDBACK_STATUSES, type FeedbackKind, type FeedbackStatus } from "@/modules/feedback/constants";
import { reopenReturnedErrors } from "@/server/services/platform-errors.service";
import { KnownIssuesAdmin } from "@/modules/platform/wave7-controls";
import { listKnownIssues } from "@/server/services/platform-wave7.service";
import { monthlyValue } from "@/server/services/platform-ops.service";
import { requirePlatform } from "@/server/platform";
import { feedbackOrganizations, listFeedbackReports } from "@/server/services/feedback.service";

export const metadata: Metadata = { title: "Administração — reportes" };
export const dynamic = "force-dynamic";

const formatMoney = (cents: number) => (cents / 100).toLocaleString("pt-BR", { style: "currency", currency: "BRL" });

const STATUS_TONE: Record<FeedbackStatus, "warning" | "info" | "success"> = { OPEN: "warning", IN_PROGRESS: "info", RESOLVED: "success" };
const META_LABEL: Record<string, string> = {
  viewport: "Janela", screen: "Tela", pixelRatio: "Densidade", timezone: "Fuso", language: "Idioma", platform: "Sistema", clientTime: "Hora no navegador", theme: "Tema", role: "Papel", userAgent: "Navegador", correlationId: "Ref.",
};

type SP = { ordem?: string; status?: string; tipo?: string; escritorio?: string; q?: string; id?: string };

export default async function FeedbackReportsPage({ searchParams }: { searchParams: Promise<SP> }) {
  const { pc } = await requirePlatform();
  await reopenReturnedErrors();
  const sp = await searchParams;
  // padrão: só o que falta tratar (abertos e em andamento); "todos" mostra também os resolvidos
  const status = (FEEDBACK_STATUSES as readonly string[]).includes(sp.status ?? "") ? (sp.status as FeedbackStatus) : sp.status === "todos" ? undefined : "PENDING";
  const kind = (FEEDBACK_KINDS as readonly string[]).includes(sp.tipo ?? "") ? (sp.tipo as FeedbackKind) : undefined;
  const organizationId = uuidSchema.safeParse(sp.escritorio).success ? sp.escritorio : undefined;
  const [r, orgs] = await Promise.all([listFeedbackReports(pc, { status, kind, organizationId, q: sp.q }), feedbackOrganizations(pc)]);
  const replies = await listCannedReplies(pc);
  const value = await monthlyValue(pc, r.items.map((i) => i.organization.id));
  const items = sp.ordem === "valor" ? [...r.items].sort((a, b) => (value.get(b.organization.id) ?? 0) - (value.get(a.organization.id) ?? 0)) : r.items;

  return (
    <div>
      <PageHeader
        title="Reportes de problemas e sugestões"
        description="Enviados pelos usuários dos escritórios pelo botão “Reportar problema”. A anotação interna e o status não aparecem para o escritório."
      />
      <nav aria-label="Reportes por status" className="mb-4 grid grid-cols-1 gap-3 sm:grid-cols-3">
        {FEEDBACK_STATUSES.map((s) => (
          <Link key={s} href={`/admin/reportes?status=${s}`} aria-current={status === s ? "page" : undefined} className="rounded-lg hover:opacity-80 aria-[current=page]:ring-2 aria-[current=page]:ring-primary">
            <Kpi label={FEEDBACK_STATUS_LABEL[s]} value={r.byStatus[s]} />
          </Link>
        ))}
      </nav>
      <CannedReplies items={replies} />
      <KnownIssuesAdmin items={await listKnownIssues()} />
      <form method="get" className="mb-4 flex flex-wrap gap-2" role="search" aria-label="Filtrar reportes">
        <label htmlFor="q" className="sr-only">Buscar</label>
        <Input id="q" name="q" defaultValue={sp.q ?? ""} placeholder="Texto ou página" className="w-full sm:w-56" />
        <label htmlFor="status" className="sr-only">Status</label>
        <Select id="status" name="status" defaultValue={status === "PENDING" ? "" : (status ?? "todos")} className="w-full sm:w-48">
          <option value="">Abertos e em andamento</option>
          <option value="todos">Todos os status</option>
          {FEEDBACK_STATUSES.map((s) => <option key={s} value={s}>{FEEDBACK_STATUS_LABEL[s]}</option>)}
        </Select>
        <label htmlFor="tipo" className="sr-only">Tipo</label>
        <Select id="tipo" name="tipo" defaultValue={kind ?? ""} className="w-full sm:w-48">
          <option value="">Todos os tipos</option>
          {FEEDBACK_KINDS.map((k) => <option key={k} value={k}>{FEEDBACK_KIND_LABEL[k]}</option>)}
        </Select>
        <label htmlFor="escritorio" className="sr-only">Escritório</label>
        <Select id="escritorio" name="escritorio" defaultValue={organizationId ?? ""} className="w-full sm:w-60">
          <option value="">Todos os escritórios</option>
          {orgs.map((o) => <option key={o.id} value={o.id}>{o.name} ({o.count})</option>)}
        </Select>
        <Select name="ordem" aria-label="Ordem" defaultValue={sp.ordem ?? ""} className="w-full sm:w-52">
          <option value="">Mais recentes primeiro</option>
          <option value="valor">Quem paga mais primeiro</option>
        </Select>
        <button type="submit" className={buttonVariants({ variant: "secondary" })}>Filtrar</button>
        {sp.q || sp.status || sp.tipo || sp.escritorio ? <Link href="/admin/reportes" className={buttonVariants({ variant: "ghost" })}>Limpar</Link> : null}
      </form>

      {r.total > r.items.length ? <p className="mb-2 text-xs text-warning">Mostrando os {r.items.length} mais recentes de {r.total}.</p> : null}
      {items.length === 0 ? (
        <Card className="p-10 text-center text-sm text-muted">Nenhum reporte {status !== "PENDING" || kind || organizationId || sp.q ? "com esses filtros" : "pendente"}.</Card>
      ) : (
        <ul className="space-y-3" aria-label="Reportes">
          {items.map((i) => {
            const meta = (i.metadata && typeof i.metadata === "object" && !Array.isArray(i.metadata) ? i.metadata : {}) as Record<string, unknown>;
            return (
              <li key={i.id} id={i.id} data-testid="feedback-row">
                <Card className={`grid gap-4 p-4 md:grid-cols-[minmax(0,1fr)_260px] ${sp.id === i.id ? "ring-2 ring-primary" : ""}`}>
                  <div className="min-w-0 space-y-2">
                    <div className="flex flex-wrap items-center gap-2">
                      <Badge tone={i.kind === "PROBLEM" ? "danger" : "accent"}>{FEEDBACK_KIND_LABEL[i.kind]}</Badge>
                      <Badge tone={STATUS_TONE[i.status]}>{FEEDBACK_STATUS_LABEL[i.status]}</Badge>
                      <span className="text-xs text-muted">{formatDateTime(i.createdAt)}</span>
                      <span className="text-xs text-muted">Sugestão: {suggestTriage(i.description).area}{suggestTriage(i.description).urgent ? " · parece urgente" : ""}</span>
                    </div>
                    <p className="text-sm">
                      <span className="font-medium">{i.organization.name}</span>
                      {value.get(i.organization.id) ? <span className="text-muted"> · paga {formatMoney(value.get(i.organization.id)!)}/mês</span> : null}
                      <span className="text-muted"> · {i.user ? `${i.user.name} (${i.user.email})` : "usuário removido"}</span>
                    </p>
                    <p className="whitespace-pre-wrap break-words text-sm leading-6">{i.description}</p>
                    <p className="break-all text-xs text-muted">Página: <code className="text-fg">{i.pageUrl}</code></p>
                    {i.attachmentName ? (
                      <p className="text-xs">
                        Anexo:{" "}
                        <a href={`/api/admin/feedback/${i.id}/attachment${i.attachmentMimeType?.startsWith("image/") ? "?inline=1" : ""}`} target="_blank" rel="noopener noreferrer" className="underline">
                          {i.attachmentName}
                        </a>{" "}
                        <span className="text-muted">({Math.max(1, Math.round((i.attachmentSize ?? 0) / 1024))} KB)</span>
                      </p>
                    ) : null}
                    {i.errorRef ? (
                      <details className="text-xs text-muted" data-testid="feedback-error">
                        <summary className="cursor-pointer select-none text-danger">Abrir o erro do momento (ref. {i.errorRef.slice(0, 8)})</summary>
                        {i.error ? (
                          <div className="mt-1 space-y-1 rounded-md border border-border p-2">
                            <p>{i.error.source} · {formatDateTime(i.error.createdAt)}</p>
                            <p className="break-all font-mono text-fg">{i.error.message}</p>
                            <p>Mesmo erro nos últimos 7 dias: {i.error.last7Days}</p>
                          </div>
                        ) : (
                          <p className="mt-1">Este erro já foi apagado (guardamos por cerca de 30 dias).</p>
                        )}
                      </details>
                    ) : null}
                    <details className="text-xs text-muted">
                      <summary className="cursor-pointer select-none">Contexto técnico</summary>
                      <dl className="mt-1 grid grid-cols-[auto_1fr] gap-x-3 gap-y-0.5">
                        {Object.entries(meta).filter(([, v]) => v !== null && v !== "").map(([k, v]) => (
                          <div key={k} className="contents">
                            <dt>{META_LABEL[k] ?? k}</dt>
                            <dd className="break-all text-fg">{String(v)}</dd>
                          </div>
                        ))}
                      </dl>
                    </details>
                    {i.resolvedAt ? <p className="text-xs text-success">Resolvido em {formatDateTime(i.resolvedAt)}</p> : null}
                    {i.notifiedAt ? <p className="text-xs text-muted">Quem pediu foi avisado em {formatDateTime(i.notifiedAt)} ({i.notifiedEmail ? "no sistema e por e-mail" : "só no sistema"}).</p> : null}
                  </div>
                  <div className="space-y-2">
                    <FeedbackStatusControl id={i.id} status={i.status} note={i.platformNote} />
                    <ToProposalButton reportId={i.id} />
                    <ReportToArticle />
                  </div>
                </Card>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
