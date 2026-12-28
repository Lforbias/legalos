import Link from "next/link";
import { Card, CardBody, CardHeader } from "@/components/ui/card";
import { formatDate } from "@/lib/dates/format";
import { formatYmd } from "@/lib/dates/ymd";
import { explainMovement } from "@/lib/judicial/movement-explain";
import { SendToClient } from "@/modules/whatsapp/send-to-client";
import type { TenantContext } from "@/server/context";
import { listCaseEvents } from "@/server/services/case.service";
import { caseMessageTargets } from "@/server/services/chat-send.service";
import { cachedInterpretation, movementAiAvailability } from "@/server/services/movement-ai.service";
import { caseNextStep } from "./case-activities";
import { movementMessage } from "./movement-message";

/** "Em que pé está": última movimentação do tribunal, próximo passo e o aviso ao cliente (sempre revisado antes de enviar). */
export async function CaseStandingCard({ ctx, caseId, orgName }: { ctx: TenantContext; caseId: string; orgName: string }) {
  const tz = ctx.timezone;
  const [[last], next, targets] = await Promise.all([
    listCaseEvents(ctx, caseId, "IMPORTED", 1),
    caseNextStep(ctx, caseId),
    caseMessageTargets(ctx, caseId, orgName),
  ]);
  const ai = last && targets.length ? await movementAiAvailability(ctx, caseId) : null;
  const interpretation = last && ai && !ai.confidential ? cachedInterpretation(last) : null;
  const explained = last ? explainMovement(last.title, last.description) : null;
  // sem tradução da movimentação, fica a mensagem simples sobre a situação do processo (nunca o texto técnico)
  const plain = (name: string) => interpretation?.textoCliente || (last && explained?.client ? movementMessage(name, last, tz, explained.client) : null);
  return (
    <Card data-testid="case-standing">
      <CardHeader title="Em que pé está" />
      <CardBody className="space-y-3">
        <dl className="grid gap-4 sm:grid-cols-2">
          <div>
            <dt className="text-xs text-muted">Última movimentação do tribunal</dt>
            <dd className="mt-0.5 text-sm">
              {last ? (
                <>
                  <Link href={`/processos/${caseId}?aba=andamentos`} className="font-medium hover:underline">{last.title}</Link>
                  <span className="text-muted"> · {formatDate(last.occurredAt, tz)}</span>
                </>
              ) : <span className="text-muted">Nenhuma até agora.</span>}
            </dd>
          </div>
          {next !== undefined ? (
            <div>
              <dt className="text-xs text-muted">Próximo passo</dt>
              <dd className="mt-0.5 text-sm">
                {next ? (
                  <>
                    {next.kind}: <Link href={next.href} className="font-medium hover:underline">{next.title}</Link>
                    <span className="text-muted"> · {next.date ? `${formatYmd(next.date)}${next.time ? `, ${next.time}` : ""}` : "sem data"}</span>
                  </>
                ) : <span className="text-muted">Nada agendado. Use “Nova atividade”.</span>}
              </dd>
            </div>
          ) : null}
        </dl>
        {targets.length ? (
          <div className="flex flex-wrap items-start gap-2" data-testid="send-client-card">
            {targets.map((t) => (
              <SendToClient
                key={t.clientId}
                compact
                source="case"
                caseId={caseId}
                label={targets.length > 1 ? `Avisar ${t.name.split(" ")[0]}` : "Avisar o cliente"}
                ai={last && ai?.canAsk ? { kind: "movement", id: last.id } : undefined}
                target={{ ...t, suggested: plain(t.name) ?? t.suggested }}
              />
            ))}
          </div>
        ) : null}
      </CardBody>
    </Card>
  );
}
