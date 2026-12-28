import { Alert } from "@/components/ui/alert";
import { Card, CardBody, CardHeader } from "@/components/ui/card";
import { formatDateTime } from "@/lib/dates/format";
import type { TenantContext } from "@/server/context";
import { getTitleAccount } from "@/server/services/title-account.service";
import { CloseChargeButton } from "./title-account-ui";

/** Conta do título: aviso de cobrança que sobrou e a história completa, em ordem. */
export async function TitleAccount({ ctx, entryId, canWrite }: { ctx: TenantContext; entryId: string; canWrite: boolean }) {
  const data = await getTitleAccount(ctx, entryId);
  return (
    <>
      {data.openCharges.length ? (
        <Alert tone="warning" className="mt-4">
          <p>{data.settled ? "Este título está quitado ou cancelado, mas ainda há cobrança que o cliente pode pagar. Encerrar?" : "O saldo diminuiu, mas há cobrança aberta no valor antigo. Encerrar para gerar outra?"}</p>
          <ul className="mt-2 flex flex-wrap items-center gap-3">
            {data.openCharges.map((c) => (
              <li key={c.id}>{canWrite ? <CloseChargeButton entryId={entryId} id={c.id} provider={c.provider} label={`${c.label} de ${c.value}`} /> : `${c.label} de ${c.value}`}</li>
            ))}
          </ul>
        </Alert>
      ) : null}
      <Card className="mt-4">
        <CardHeader title="Conta do título" description="Cobranças, recebimentos, baixas, extrato e avisos, em ordem." />
        <CardBody>
          <ol className="space-y-2" data-testid="title-history">
            {data.events.map((e, i) => (
              <li key={i} className="text-sm">
                <span className="text-xs text-muted">{formatDateTime(e.at, ctx.timezone)}</span> · <span className="font-medium">{e.title}</span>
                {e.detail ? <p className="text-xs text-muted">{e.detail}</p> : null}
              </li>
            ))}
          </ol>
        </CardBody>
      </Card>
    </>
  );
}
