import type { Metadata } from "next";
import Link from "next/link";
import { AccessDenied } from "@/components/layout/access-denied";
import { PageHeader } from "@/components/layout/page-header";
import { Badge } from "@/components/ui/badge";
import { Card, CardBody, CardHeader } from "@/components/ui/card";
import { db } from "@/lib/db/client";
import { formatYmd } from "@/lib/dates/ymd";
import { formatMoneyBR } from "@/lib/validation/money";
import { AcertoForm, AcertoPicker, AcertoTransfer } from "@/modules/finance/acerto-ui";
import { FinanceNav } from "@/modules/finance/finance-nav";
import { CopyProposalButton as CopyButton } from "@/modules/crm/copy-button";
import { can } from "@/server/context";
import { acertoContext, listAcertos } from "@/server/services/acerto.service";
import { caseVisibility } from "@/server/services/case.service";
import { listAccounts } from "@/server/services/finance.service";
import { requireTenant } from "@/server/session";

export const metadata: Metadata = { title: "Acerto de alvará" };
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const link = "text-primary-text underline";

export default async function AcertoPage({ searchParams }: { searchParams: Promise<{ cliente?: string; processo?: string }> }) {
  const { ctx } = await requireTenant();
  if (!can(ctx, "finance:read")) return <AccessDenied />;
  const sp = await searchParams;
  const caseId = sp.processo && UUID.test(sp.processo) ? sp.processo : null;
  let clientId = sp.cliente && UUID.test(sp.cliente) ? sp.cliente : null;
  // vindo só com o processo, usa o nosso cliente nele
  if (!clientId && caseId) {
    const p = await db.caseParty.findFirst({ where: { organizationId: ctx.organizationId, caseId, isOurClient: true, clientId: { not: null }, case: { is: caseVisibility(ctx) } }, select: { clientId: true } });
    clientId = p?.clientId ?? null;
  }
  const [list, accounts, data] = await Promise.all([listAcertos(ctx), listAccounts(ctx), clientId ? acertoContext(ctx, clientId, caseId) : null]);
  const canWrite = can(ctx, "finance:write");
  return (
    <div className="mx-auto max-w-7xl space-y-4">
      <PageHeader title="Acerto de alvará" description="Do valor liberado ao líquido do cliente, com o PDF da conta, o recibo e a mensagem prontos. O Pix é feito por você no banco." />
      <FinanceNav current="acerto" />
      {canWrite ? (
        <Card>
          <CardHeader title="Novo acerto" description="Ao registrar, o valor entra em Dinheiro de terceiros e os honorários e despesas são retidos dele." />
          <CardBody className="space-y-4">
            <AcertoPicker client={data?.client ?? null} kase={data?.case ?? null} canCases={can(ctx, "cases:read")} />
            {data ? <AcertoForm key={`${data.client.id}:${data.case?.id ?? ""}`} data={data} accounts={accounts.map((a) => ({ id: a.id, name: a.name }))} timezone={ctx.timezone} /> : <p className="text-sm text-muted">Escolha o cliente para começar.</p>}
          </CardBody>
        </Card>
      ) : null}
      <Card>
        <CardHeader title="Acertos registrados" description="Errou a conta? Estorne os movimentos em Dinheiro de terceiros e registre de novo." />
        {list.length ? (
          <ul className="divide-y divide-border">
            {list.map((a) => (
              <li key={a.id} className="space-y-2 px-5 py-3 text-sm">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span><span className="font-medium">{a.clientName}</span>{a.caseLabel ? ` · ${a.caseLabel}` : ""} · {formatYmd(a.receivedOn)}</span>
                  <Badge tone={a.status === "REPASSADO" ? "success" : a.status === "ESTORNADO" ? "neutral" : "warning"}>{a.status === "REPASSADO" ? "Concluído" : a.status === "ESTORNADO" ? "Estornado" : "Falta repassar"}</Badge>
                </div>
                <p className="tabular-nums text-muted">Liberado {formatMoneyBR(a.gross)} · honorários {formatMoneyBR(a.fee)}{a.expenses.length ? ` · despesas ${a.expenses.map((e) => `${e.description} ${formatMoneyBR(e.amount)}`).join(", ")}` : ""} · <strong className="text-fg">líquido {formatMoneyBR(a.net)}</strong></p>
                {a.status !== "ESTORNADO" ? (
                  <>
                    {a.status === "A_REPASSAR" && canWrite ? <AcertoTransfer id={a.id} timezone={ctx.timezone} net={a.net} /> : null}
                    <div className="flex flex-wrap items-center gap-3">
                      <a className={link} href={`/api/financeiro/acerto?id=${a.id}&tipo=acerto`}>Conta para o cliente (PDF)</a>
                      {a.status === "REPASSADO" && a.net !== "0.00" ? <a className={link} href={`/api/financeiro/acerto?id=${a.id}&tipo=recibo`}>Recibo do cliente (PDF)</a> : null}
                      {a.feeEntryId ? <Link className={link} href={`/financeiro/lancamentos/${a.feeEntryId}`}>Honorário lançado</Link> : null}
                    </div>
                    <details>
                      <summary className="cursor-pointer text-muted">Mensagem para o cliente</summary>
                      <pre className="my-2 whitespace-pre-wrap rounded-lg border border-border p-3 font-sans">{a.message}</pre>
                      <CopyButton text={a.message} />
                    </details>
                  </>
                ) : null}
              </li>
            ))}
          </ul>
        ) : <CardBody><p className="text-sm text-muted">Nenhum acerto ainda.</p></CardBody>}
      </Card>
    </div>
  );
}
