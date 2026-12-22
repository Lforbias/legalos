import type { Metadata } from "next";
import { PageHeader } from "@/components/layout/page-header";
import { Badge } from "@/components/ui/badge";
import { Card } from "@/components/ui/card";
import { formatDateTime } from "@/lib/dates/format";
import { ProposalDecision } from "@/modules/approvals/decision-controls";
import { requirePlatform } from "@/server/platform";
import { listProposals } from "@/server/services/approvals.service";

export const metadata: Metadata = { title: "Administração — aprovações" };
export const dynamic = "force-dynamic";

const STATUS = {
  APPROVED: { label: "Aprovada, na fila", tone: "info" },
  REJECTED: { label: "Recusada", tone: "danger" },
  DONE: { label: "Feita", tone: "success" },
} as const;

export default async function ApprovalsPage() {
  const { pc } = await requirePlatform();
  const { pending, others } = await listProposals(pc);

  return (
    <div>
      <PageHeader title="Aprovações de mudanças" description="Nada é alterado no produto antes de você aprovar. Aprovou, a mudança entra na fila para ser feita." />

      <h2 className="mb-2 text-sm font-semibold">Esperando você ({pending.length})</h2>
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
                    <span className="text-xs text-muted">{formatDateTime(p.createdAt)}</span>
                  </div>
                  <h3 className="text-base font-medium">{p.title}</h3>
                  <p className="whitespace-pre-wrap break-words text-sm leading-6">{p.summary}</p>
                </div>
                <ProposalDecision id={p.id} />
              </Card>
            </li>
          ))}
        </ul>
      )}

      {others.length ? (
        <>
          <h2 className="mb-2 mt-8 text-sm font-semibold">Histórico</h2>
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
                    {p.adminNote ? <p className="text-xs text-muted">Sua observação: {p.adminNote}</p> : null}
                    {p.resultNote ? <p className="whitespace-pre-wrap text-xs text-muted">O que foi feito: {p.resultNote}</p> : null}
                  </Card>
                </li>
              );
            })}
          </ul>
        </>
      ) : null}
    </div>
  );
}
