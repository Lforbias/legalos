import { ProposalPreview } from "@/modules/platform/wave11-controls";
import type { Metadata } from "next";
import { PageHeader } from "@/components/layout/page-header";
import { Badge } from "@/components/ui/badge";
import { Card } from "@/components/ui/card";
import { formatDateTime } from "@/lib/dates/format";
import { buttonVariants } from "@/components/ui/button";
import { Input } from "@/components/ui/form";
import { SnoozeControl } from "@/modules/platform/tools-controls";
import { ProposalDecision } from "@/modules/approvals/decision-controls";
import { AdminSection, Kpi } from "@/modules/platform/admin-ui";
import { requirePlatform } from "@/server/platform";
import { isRiskyChange } from "@/lib/admin/insights";
import { listProposals } from "@/server/services/approvals.service";
import { BackToQueueButton, ChangeRequestForm, ReviewForm, ScoreControl } from "@/modules/platform/wave5-controls";
import { byPriority, dueReviews, REVIEW_AFTER_DAYS } from "@/server/services/platform-wave5.service";

export const metadata: Metadata = { title: "Administração — aprovações" };
export const dynamic = "force-dynamic";

const STATUS = {
  APPROVED: { label: "Aprovada, na fila", tone: "info" },
  REJECTED: { label: "Recusada", tone: "danger" },
  DONE: { label: "Feita", tone: "success" },
} as const;

export default async function ApprovalsPage({ searchParams }: { searchParams: Promise<{ q?: string }> }) {
  const q = (await searchParams).q;
  const { pc } = await requirePlatform();
  const { pending: queue, others, snoozed, adjusting } = await listProposals(pc, q);
  const pending = byPriority(queue);
  const reviews = await dueReviews(pc);

  return (
    <div>
      <PageHeader title="Aprovações de mudanças" description="Nada é alterado no produto antes de você aprovar. Aprovou, a mudança entra na fila para ser feita." />

      <div className="mb-6 grid grid-cols-2 gap-3 md:grid-cols-4">
        <Kpi label="Pendentes" value={pending.length} />
        <Kpi label="Na fila" value={others.filter((p) => p.status === "APPROVED").length} hint="No histórico abaixo" />
        <Kpi label="Feitas" value={others.filter((p) => p.status === "DONE").length} hint="No histórico abaixo" />
        <Kpi label="Recusadas" value={others.filter((p) => p.status === "REJECTED").length} hint="No histórico abaixo" />
      </div>

      <AdminSection title={`Esperando você (${pending.length})`}>
        {pending.length === 0 ? (
          <Card className="p-8 text-center text-sm text-muted">Nada para aprovar agora.</Card>
        ) : (
          <ul className="space-y-3" aria-label="Propostas pendentes">
            {pending.map((p) => (
              <li key={p.id} data-testid="proposal-row">
                <Card className="grid gap-4 p-4 md:grid-cols-[1fr_280px]">
                  <div className="min-w-0 space-y-2">
                    <div className="flex flex-wrap items-center gap-2">
                      <Badge tone="accent">{p.area}</Badge>
                      {isRiskyChange(p) ? <Badge tone="danger">Risco alto</Badge> : null}
                      <span className="text-xs text-muted">{formatDateTime(p.createdAt)}</span>
                    </div>
                    <h3 className="text-base font-medium">{p.title}</h3>
                    <p className="whitespace-pre-wrap break-words text-sm leading-6">{p.summary}</p>
                    <ProposalPreview id={p.id} previewUrl={p.previewUrl} beforeNote={p.beforeNote} afterNote={p.afterNote} />
                  </div>
                  <div className="space-y-3">
                    <ScoreControl id={p.id} impact={p.impact} effort={p.effort} />
                    <ProposalDecision id={p.id} risky={isRiskyChange(p)} />
                    <ChangeRequestForm id={p.id} />
                    <SnoozeControl id={p.id} snoozed={false} />
                  </div>
                </Card>
              </li>
            ))}
          </ul>
        )}
      </AdminSection>

      {adjusting.length ? (
        <AdminSection title={`Aguardando ajuste (${adjusting.length})`}>
          <Card>
            <ul className="divide-y divide-border">
              {adjusting.map((p) => (
                <li key={p.id} className="flex flex-wrap items-center justify-between gap-2 px-4 py-2 text-sm">
                  <span className="min-w-0">{p.title}<span className="block text-xs text-muted">Pedido: {p.changeRequest}</span></span>
                  <BackToQueueButton id={p.id} />
                </li>
              ))}
            </ul>
          </Card>
        </AdminSection>
      ) : null}

      {reviews.length ? (
        <AdminSection title={`Conferir o resultado (${reviews.length})`}>
          <Card>
            <ul className="divide-y divide-border">
              {reviews.map((p) => (
                <li key={p.id} className="space-y-1 px-4 py-2 text-sm">
                  <p>{p.title} <span className="text-muted">· feita em {formatDateTime(p.doneAt!)}</span></p>
                  <ReviewForm id={p.id} />
                </li>
              ))}
            </ul>
          </Card>
        </AdminSection>
      ) : null}

      {snoozed.length ? (
        <AdminSection title={`Adiadas (${snoozed.length})`}>
          <Card>
            <ul className="divide-y divide-border">
              {snoozed.map((p) => (
                <li key={p.id} className="flex flex-wrap items-center justify-between gap-2 px-4 py-2 text-sm">
                  <span>{p.title} <span className="text-muted">· volta em {formatDateTime(p.snoozedUntil!)}</span></span>
                  <SnoozeControl id={p.id} snoozed />
                </li>
              ))}
            </ul>
          </Card>
        </AdminSection>
      ) : null}

      <AdminSection title="Diário de decisões">
        <form method="get" className="mb-2 flex gap-2" role="search" aria-label="Buscar decisões">
          <Input name="q" aria-label="Buscar decisão" defaultValue={q ?? ""} placeholder="Buscar por assunto ou motivo" className="w-full sm:w-72" />
          <button type="submit" className={buttonVariants({ variant: "secondary" })}>Buscar</button>
        </form>
        {others.length === 0 ? <Card className="p-8 text-center text-sm text-muted">{q ? "Nenhuma decisão com esse texto." : "Nenhuma proposta decidida ainda."}</Card> : (
          <ul className="space-y-2" aria-label="Histórico de propostas">
            {others.map((p) => {
              const s = STATUS[p.status as keyof typeof STATUS];
              return (
                <li key={p.id}>
                  <Card className="space-y-1 p-3 text-sm">
                    <div className="flex flex-wrap items-center gap-2">
                      <Badge tone={s.tone}>{s.label}</Badge>
                      <span className="font-medium">{p.title}</span>
                      <span className="text-xs text-muted">{formatDateTime(p.updatedAt)}</span>
                    </div>
                    {p.publishAfter && p.status === "APPROVED" ? <p className="text-xs text-muted">Marcada para {formatDateTime(p.publishAfter)}</p> : null}
                    {p.rollbackPlan ? <p className="text-xs text-muted">Plano de volta: {p.rollbackPlan}</p> : null}
                    {p.adminNote ? <p className="text-xs text-muted">Sua observação: {p.adminNote}</p> : null}
                    {p.reviewNote ? <p className="text-xs text-muted">Depois de {REVIEW_AFTER_DAYS} dias: {p.reviewNote}</p> : null}
                    {p.resultNote ? <p className="whitespace-pre-wrap text-xs text-muted">O que foi feito: {p.resultNote}</p> : null}
                  </Card>
                </li>
              );
            })}
          </ul>
        )}
      </AdminSection>
    </div>
  );
}
