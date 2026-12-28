import { Badge } from "@/components/ui/badge";
import { Card, CardBody, CardHeader } from "@/components/ui/card";
import { db } from "@/lib/db/client";
import { formatYmd, todayYmd } from "@/lib/dates/ymd";
import { centsBR, formatBp, PENALTY_BASE_LABEL, type ParcelState } from "@/lib/finance/settlement";
import { SendToClient } from "@/modules/whatsapp/send-to-client";
import { can, type TenantContext } from "@/server/context";
import { caseMessageTargets } from "@/server/services/chat-send.service";
import { listActiveMembers } from "@/server/services/members";
import { listCaseSettlements } from "@/server/services/settlement.service";
import { CancelSettlement, CopyFacts, InstallmentPayment, SettlementForm } from "./ui";

const STATE: Record<ParcelState, { label: string; tone: "success" | "warning" | "danger" | "neutral" }> = {
  PAGA: { label: "Paga", tone: "success" },
  PAGA_DEPOIS: { label: "Paga depois da data: conferir multa", tone: "warning" },
  ATRASADA: { label: "Sem baixa: em atraso", tone: "danger" },
  HOJE: { label: "Vence hoje", tone: "warning" },
  A_VENCER: { label: "A vencer", tone: "neutral" },
};

/** Acordo do processo. `onlyIfRelevant`: no resumo, só aparece se já há acordo ou uma audiência terminou em acordo. */
export async function SettlementPanel({ ctx, caseId, orgName, onlyIfRelevant = false }: { ctx: TenantContext; caseId: string; orgName: string; onlyIfRelevant?: boolean }) {
  const list = await listCaseSettlements(ctx, caseId);
  const canWrite = can(ctx, "tasks:write");
  const settled = !list.length && (await db.agendaEvent.count({ where: { organizationId: ctx.organizationId, caseId, deletedAt: null, outcome: "SETTLED" } })) > 0;
  if (!list.length && (onlyIfRelevant ? !settled || !canWrite : !canWrite)) return null;
  const [members, parties, targets] = await Promise.all([
    canWrite ? listActiveMembers(ctx) : Promise.resolve([]),
    db.caseParty.findMany({ where: { caseId, organizationId: ctx.organizationId, isOurClient: true, client: { deletedAt: null } }, select: { client: { select: { id: true, name: true } } } }),
    can(ctx, "whatsapp:read") ? caseMessageTargets(ctx, caseId, orgName) : Promise.resolve([]),
  ]);
  const clients = can(ctx, "clients:read") ? parties.flatMap((p) => (p.client ? [p.client] : [])) : [];
  const today = todayYmd(ctx.timezone);
  return (
    <Card id="acordo" data-testid="settlement-panel">
      <CardHeader title="Acordo" description="Vigiado até a última parcela. Sem baixa no dia seguinte ao vencimento, a equipe é avisada." />
      <CardBody className="space-y-6">
        {settled ? <p className="text-sm">Há audiência com acordo e nenhuma parcela cadastrada.</p> : null}
        {list.map((s) => {
          const target = targets.find((t) => t.clientId === s.clientId);
          return (
            <section key={s.id} className="space-y-3">
              <p className="text-sm">
                <strong>{centsBR(s.total)}</strong> em {s.parcels.length}× · saldo {centsBR(s.balanceCents)}
                {s.penaltyBp ? ` · multa de ${formatBp(s.penaltyBp)} ${PENALTY_BASE_LABEL[s.penaltyBase]}` : " · sem multa informada"}
                {s.reportDays !== null ? ` · informar atraso em até ${s.reportDays} dias` : ""}
              </p>
              {s.notes ? <p className="whitespace-pre-wrap text-xs text-muted">{s.notes}</p> : null}
              {s.late.length ? (
                <p role="alert" className="text-sm font-medium text-danger">
                  {s.late.length === 1 ? "1 parcela em atraso" : `${s.late.length} parcelas em atraso`}: {centsBR(s.overdueCents)}
                  {s.penaltyCents ? ` + multa calculada de ${centsBR(s.penaltyCents)}` : ""}
                </p>
              ) : null}
              <ul className="divide-y divide-border">
                {s.parcels.map((p) => (
                  <li key={p.id} className="flex flex-wrap items-center gap-x-3 gap-y-2 py-2 text-sm">
                    <span className="min-w-0 flex-1">
                      {p.number}/{s.parcels.length} · {formatYmd(p.dueDate)} · {centsBR(p.amountCents)} <Badge tone={STATE[p.state].tone}>{STATE[p.state].label}</Badge>
                      {p.paidOn ? <span className="text-muted"> em {formatYmd(p.paidOn)}</span> : null}
                      {p.state === "ATRASADA" && p.reportUntil ? <span className="text-danger"> · informar o atraso até {formatYmd(p.reportUntil)}</span> : null}
                    </span>
                    {canWrite ? <InstallmentPayment id={p.id} number={p.number} paid={Boolean(p.paidOn)} today={today} /> : null}
                    {target && (p.state === "ATRASADA" || p.state === "HOJE") ? (
                      <SendToClient
                        compact
                        source="case"
                        caseId={caseId}
                        label="Perguntar ao cliente"
                        target={{ ...target, suggested: `Olá, ${target.name.split(" ")[0]}! Aqui é da equipe do ${orgName}. A parcela ${p.number}/${s.parcels.length} do acordo, de ${centsBR(p.amountCents)}, ${p.state === "HOJE" ? "vence hoje" : `vencia em ${formatYmd(p.dueDate)}`}. Você já recebeu esse valor?` }}
                      />
                    ) : null}
                  </li>
                ))}
              </ul>
              {s.facts ? <CopyFacts text={s.facts} /> : null}
              {canWrite ? <CancelSettlement id={s.id} /> : null}
            </section>
          );
        })}
        {canWrite ? (
          <SettlementForm caseId={caseId} members={members.map((m) => ({ id: m.id, name: m.name }))} clients={clients} userId={ctx.userId} canFee={can(ctx, "finance:write")} startOpen={settled} />
        ) : null}
      </CardBody>
    </Card>
  );
}
