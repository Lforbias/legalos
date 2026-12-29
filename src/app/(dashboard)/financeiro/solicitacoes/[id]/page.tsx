import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { PageHeader } from "@/components/layout/page-header";
import { RecordBackLink } from "@/components/layout/record-back-link";
import { Badge } from "@/components/ui/badge";
import { Card, CardBody, CardHeader } from "@/components/ui/card";
import { formatDateTime } from "@/lib/dates/format";
import { formatYmd, todayYmd } from "@/lib/dates/ymd";
import { REQUEST_STATUS_LABEL, REQUEST_STATUS_TONE, type RequestStatus } from "@/lib/finance/request";
import { NotFoundError } from "@/lib/permissions/check";
import { formatMoneyBR } from "@/lib/validation/money";
import { AttachDocument, LaunchForm, LinkEntryForm, RequestConversation } from "@/modules/finance/request-ui";
import { ENTRY_STATUS_LABEL } from "@/modules/finance/schemas";
import { can } from "@/server/context";
import { canExecuteRequests, getFinanceRequest } from "@/server/services/finance-request.service";
import { listAccounts } from "@/server/services/finance.service";
import { requireTenant } from "@/server/session";

export const metadata: Metadata = { title: "Solicitação financeira" };
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const KIND = { comment: "comentou", return: "devolveu com dúvida", reply: "respondeu", done: "concluiu", cancel: "cancelou" } as const;

export default async function RequestPage({ params }: { params: Promise<{ id: string }> }) {
  const { ctx } = await requireTenant();
  const { id } = await params;
  if (!UUID.test(id)) notFound();
  const r = await getFinanceRequest(ctx, id).catch((e) => (e instanceof NotFoundError ? null : Promise.reject(e)));
  if (!r) notFound();
  const writer = canExecuteRequests(ctx);
  const open = r.status === "PENDING" || r.status === "RETURNED";
  const launchable = writer && open && !r.linked.some((e) => e.status !== "CANCELED");
  const accounts = launchable ? await listAccounts(ctx) : [];
  const br = (v: string | null) => (v ? v.replace(".", ",") : "");
  const facts: [string, React.ReactNode][] = [
    ["Cliente", r.client ? (can(ctx, "clients:read") ? <Link href={`/clientes/${r.client.id}`} className="text-primary-text hover:underline">{r.client.name}</Link> : r.client.name) : "—"],
    ["Processo", r.case ? <Link href={`/processos/${r.case.id}`} className="text-primary-text hover:underline">{r.case.title}</Link> : "—"],
    ["Contrato de êxito", r.contractTitle ?? "—"],
    ["Valor total", r.amount ? formatMoneyBR(r.amount) : "—"],
    ["Entrada", r.downPayment ? formatMoneyBR(r.downPayment) : "—"],
    ["Parcelas", r.installments ?? "—"],
    ["1º vencimento", r.firstDue ? formatYmd(r.firstDue) : "—"],
    ["Comissão", r.commission ? `${r.commission.name}${r.commission.percent ? ` · ${r.commission.percent}%` : ""}` : "—"],
    ["Lançar até", r.dueOn ? formatYmd(r.dueOn) : "—"],
  ];
  return (
    <div className="mx-auto max-w-4xl">
      <RecordBackLink href="/financeiro/solicitacoes">Solicitações</RecordBackLink>
      <PageHeader title={r.title} description={`Pedido por ${r.requestedBy} em ${formatDateTime(r.createdAt, ctx.timezone)}`} />
      <div className="mb-4 flex gap-2">
        <Badge tone={REQUEST_STATUS_TONE[r.status as RequestStatus]} data-testid="request-status">{REQUEST_STATUS_LABEL[r.status as RequestStatus]}</Badge>
        {r.urgent ? <Badge tone="danger">Urgente</Badge> : null}
      </div>
      <Card>
        <CardBody className="space-y-4">
          <p className="whitespace-pre-wrap text-sm">{r.conditions}</p>
          <dl className="grid gap-3 border-t border-border pt-3 sm:grid-cols-3">
            {facts.map(([label, value]) => <div key={label}><dt className="text-xs text-muted">{label}</dt><dd className="text-sm">{value}</dd></div>)}
          </dl>
          {r.documents.length ? (
            <div className="border-t border-border pt-3">
              <p className="mb-1 text-xs text-muted">Contrato anexado</p>
              {writer || r.mine ? <AttachDocument requestId={r.id} documents={r.documents} current={r.documentId} /> : null}
              {r.documentId && r.documents.some((d) => d.id === r.documentId) ? <Link href={`/documentos/${r.documentId}`} className="text-sm text-primary-text hover:underline">Abrir documento</Link> : null}
            </div>
          ) : null}
        </CardBody>
      </Card>

      <Card className="mt-4">
        <CardHeader title="Lançamentos desta solicitação" />
        <CardBody className="space-y-4">
          {r.linked.length === 0 ? <p className="text-sm text-muted">Nada lançado ainda.</p> : (
            <ul className="divide-y divide-border text-sm">
              {r.linked.map((e) => (
                <li key={e.id} className="flex flex-wrap justify-between gap-2 py-2">
                  {can(ctx, "finance:read") ? <Link href={`/financeiro/lancamentos/${e.id}`} className="text-primary-text hover:underline">{e.description}</Link> : <span>{e.description}</span>}
                  <span className="tabular-nums">{e.amount ? `${formatMoneyBR(e.amount)} · ` : ""}vence {formatYmd(e.dueDate)} · {ENTRY_STATUS_LABEL[e.status]}</span>
                </li>
              ))}
            </ul>
          )}
          {launchable ? <LaunchForm requestId={r.id} accounts={accounts.map((a) => ({ id: a.id, name: a.name }))} initial={{ total: br(r.amount), downPayment: br(r.downPayment), downDue: todayYmd(ctx.timezone), installments: String(r.installments ?? 1), firstDue: r.firstDue ?? "" }} /> : null}
          {writer && open && r.linkable.length ? <LinkEntryForm requestId={r.id} options={r.linkable} /> : null}
        </CardBody>
      </Card>

      <Card className="mt-4">
        <CardHeader title="Conversa" />
        <CardBody className="space-y-3">
          {r.thread.map((t, i) => (
            <div key={i} className="text-sm">
              <p className="text-xs text-muted">{t.name} {KIND[t.kind]} · {formatDateTime(new Date(t.at), ctx.timezone)}</p>
              {t.text ? <p className="whitespace-pre-wrap">{t.text}</p> : null}
            </div>
          ))}
          <RequestConversation requestId={r.id} status={r.status} writer={writer} mine={r.mine} />
        </CardBody>
      </Card>
    </div>
  );
}
