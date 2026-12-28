import Link from "next/link";
import { Card, CardBody, CardHeader } from "@/components/ui/card";
import { formatDateTime } from "@/lib/dates/format";
import { dateToYmd, formatYmd, todayYmd } from "@/lib/dates/ymd";
import { can, type TenantContext } from "@/server/context";
import { caseIntakes, listIntakeLawyers } from "@/server/services/case-intake.service";
import { AnswerIntake, CancelIntake, DecideIntake, SendIntakeForm } from "./forms";

const STATUS: Record<string, string> = { PENDING: "Aguardando o advogado aceitar", RETURNED: "Devolvido: falta completar", ACCEPTED: "Aceito", REFUSED: "Recusado", CANCELED: "Cancelado" };

/** Quadro da passagem do caso, na página do processo. Só oferece o envio em caso ainda não ajuizado. */
export async function CaseIntakePanel({ ctx, caseId, preCase }: { ctx: TenantContext; caseId: string; preCase: boolean }) {
  const rows = await caseIntakes(ctx, caseId);
  const last = rows[0];
  const open = last && (last.status === "PENDING" || last.status === "RETURNED") ? last : null;
  const canWrite = can(ctx, "cases:write");
  const canSend = preCase && canWrite && !open && last?.status !== "ACCEPTED";
  if (!last && !canSend) return null;
  const lawyers = canSend ? await listIntakeLawyers(ctx) : [];
  const late = open?.status === "PENDING" && dateToYmd(open.dueOn) < todayYmd(ctx.timezone);

  return (
    <div id="passagem" className="mb-4 scroll-mt-4" data-testid="case-intake">
      <Card>
        <CardHeader title="Passagem ao advogado" action={<Link href="/processos/passagens" className="text-sm underline">Ver a fila</Link>} />
        <CardBody className="space-y-3 text-sm">
          {last ? (
            <>
              <p>
                <span className="font-medium">{STATUS[last.status] ?? last.status}</span> · {last.sentBy} → {last.lawyer} · {formatDateTime(last.sentAt, ctx.timezone)}
                {open?.status === "PENDING" ? <span className={late ? "text-danger" : "text-muted"}> · responder até {formatYmd(dateToYmd(open.dueOn))}{late ? " (atrasado)" : ""}</span> : null}
              </p>
              {last.reason ? <p className="whitespace-pre-wrap"><span className="text-muted">{last.status === "RETURNED" ? "Falta:" : "Motivo:"}</span> {last.reason}</p> : null}
              <details open={Boolean(open)}>
                <summary className="cursor-pointer text-muted">O que foi contado e prometido</summary>
                <p className="mt-2 whitespace-pre-wrap">{last.told}</p>
                {last.promised ? <p className="mt-2 whitespace-pre-wrap"><span className="text-muted">Prometido:</span> {last.promised}</p> : null}
              </details>
            </>
          ) : null}
          {canWrite && open?.status === "PENDING" && open.lawyerId === ctx.userId ? <DecideIntake key={open.id} id={open.id} /> : null}
          {canWrite && open?.status === "RETURNED" ? <AnswerIntake key={open.id} id={open.id} /> : null}
          {canWrite && open && (open.sentById === ctx.userId || can(ctx, "organization:manage")) ? <CancelIntake id={open.id} /> : null}
          {canSend ? (lawyers.length ? <SendIntakeForm caseId={caseId} lawyers={lawyers} /> : <p className="text-muted">Não há outro advogado ativo para receber o caso.</p>) : null}
        </CardBody>
      </Card>
    </div>
  );
}
