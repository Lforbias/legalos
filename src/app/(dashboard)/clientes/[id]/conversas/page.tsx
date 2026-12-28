import Link from "next/link";
import { notFound } from "next/navigation";
import { AccessDenied } from "@/components/layout/access-denied";
import { PageHeader } from "@/components/layout/page-header";
import { RecordBackLink } from "@/components/layout/record-back-link";
import { Card, CardBody, CardHeader } from "@/components/ui/card";
import { formatDateTime } from "@/lib/dates/format";
import { NotFoundError } from "@/lib/permissions/check";
import { uuidSchema } from "@/lib/validation/common";
import { UploadChatForm } from "@/modules/chat-export/ui";
import { can } from "@/server/context";
import { clientCasesForExport, listChatExports } from "@/server/services/chat-export.service";
import { getClient } from "@/server/services/client.service";
import { requireTenant } from "@/server/session";

export const metadata = { title: "Conversas exportadas" };

export default async function ChatExportsPage({ params }: { params: Promise<{ id: string }> }) {
  const { ctx, organization } = await requireTenant();
  if (!can(ctx, "clients:read") || !can(ctx, "documents:read")) return <AccessDenied />;
  const id = uuidSchema.safeParse((await params).id);
  if (!id.success) notFound();
  const client = await getClient(ctx, id.data).catch((e) => (e instanceof NotFoundError ? null : Promise.reject(e)));
  if (!client) notFound();
  const [rows, cases] = await Promise.all([listChatExports(ctx, client.id), clientCasesForExport(ctx, client.id)]);
  return (
    <div className="mx-auto max-w-4xl">
      <RecordBackLink href={`/clientes/${client.id}`}>{client.name}</RecordBackLink>
      <PageHeader title="Conversas exportadas" description="A conversa que o cliente tirou do próprio celular, em ordem, para marcar trechos e gerar o anexo." />
      {can(ctx, "documents:write") ? (
        <Card className="mb-4">
          <CardHeader title="Enviar conversa" description="No WhatsApp do cliente: abrir a conversa, menu, “Exportar conversa” e “Incluir mídia”. O arquivo é guardado como veio." />
          <CardBody><UploadChatForm clientId={client.id} cases={cases} /></CardBody>
        </Card>
      ) : null}
      <Card>
        <CardHeader title="Conversas enviadas" />
        <ul className="divide-y divide-border">
          {rows.length === 0 ? <li className="px-4 py-3 text-sm text-muted">Nenhuma conversa enviada.</li> : null}
          {rows.map((r) => (
            <li key={r.id} className="px-4 py-3">
              <Link href={`/clientes/${client.id}/conversas/${r.id}`} className="break-all text-sm font-medium hover:underline">{r.fileName}</Link>
              <p className="text-xs text-muted">{r.messageCount.toLocaleString("pt-BR")} mensagens · {r.marked} marcadas · enviada por {r.uploadedBy} em {formatDateTime(r.createdAt, organization.timezone)}</p>
            </li>
          ))}
        </ul>
      </Card>
    </div>
  );
}
