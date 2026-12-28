import Link from "next/link";
import { notFound } from "next/navigation";
import { AccessDenied } from "@/components/layout/access-denied";
import { PageHeader } from "@/components/layout/page-header";
import { RecordBackLink } from "@/components/layout/record-back-link";
import { buttonVariants } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/form";
import { chatDate, mediaKind } from "@/lib/chat-export/parse";
import { NotFoundError } from "@/lib/permissions/check";
import { uuidSchema } from "@/lib/validation/common";
import { ChatExportTools, DeleteChatExport, MarkBox } from "@/modules/chat-export/ui";
import { can } from "@/server/context";
import { getChatExport } from "@/server/services/chat-export.service";
import { requireTenant } from "@/server/session";

export const metadata = { title: "Conversa exportada" };
// transcrever vários áudios pode demorar
export const maxDuration = 120;

export default async function ChatExportPage({ params, searchParams }: { params: Promise<{ id: string; exportId: string }>; searchParams: Promise<{ q?: string; marcadas?: string; pagina?: string }> }) {
  const { ctx } = await requireTenant();
  if (!can(ctx, "clients:read") || !can(ctx, "documents:read")) return <AccessDenied />;
  const p = await params;
  const clientId = uuidSchema.safeParse(p.id);
  const exportId = uuidSchema.safeParse(p.exportId);
  if (!clientId.success || !exportId.success) notFound();
  const sp = await searchParams;
  const data = await getChatExport(ctx, exportId.data, { q: sp.q, onlyMarked: sp.marcadas === "1", page: Number(sp.pagina) || 1 }).catch((e) => (e instanceof NotFoundError ? null : Promise.reject(e)));
  if (!data || data.chat.clientId !== clientId.data) notFound();
  const { chat, messages } = data;
  const base = `/clientes/${chat.clientId}/conversas/${chat.id}`;
  const canWrite = can(ctx, "documents:write");
  const href = (page: number) => `${base}?${new URLSearchParams({ ...(sp.q ? { q: sp.q } : {}), ...(sp.marcadas === "1" ? { marcadas: "1" } : {}), pagina: String(page) })}`;

  return (
    <div className="mx-auto max-w-4xl">
      <RecordBackLink href={`/clientes/${chat.clientId}/conversas`}>Conversas exportadas</RecordBackLink>
      <PageHeader
        title={chat.fileName}
        description={`${chat.messageCount.toLocaleString("pt-BR")} mensagens. Marque os trechos que vão para o anexo.`}
        actions={<a href={`/api/chat-exports/${chat.id}/original`} className={buttonVariants({ variant: "secondary" })}>Baixar original</a>}
      />
      <p className="-mt-3 mb-3 break-all text-xs text-muted">SHA-256 do original: {chat.sha256}</p>
      {canWrite ? <div className="mb-4"><ChatExportTools exportId={chat.id} marked={data.marked} pendingAudios={data.pendingAudios} canTranscribe={can(ctx, "ai:use")} /></div> : null}
      <form method="get" role="search" aria-label="Buscar na conversa" className="mb-3 flex flex-wrap items-center gap-2">
        <label htmlFor="chat-q" className="sr-only">Buscar na conversa</label>
        <Input id="chat-q" name="q" defaultValue={sp.q ?? ""} placeholder="Buscar palavra, autor ou arquivo" className="min-w-52 flex-1" />
        <label className="flex items-center gap-1.5 text-sm"><input type="checkbox" name="marcadas" value="1" defaultChecked={sp.marcadas === "1"} />Só marcadas</label>
        <button type="submit" className={buttonVariants({ variant: "secondary" })}>Filtrar</button>
      </form>
      <Card>
        <ul className="divide-y divide-border">
          {messages.length === 0 ? <li className="px-4 py-3 text-sm text-muted">Nada encontrado.</li> : null}
          {messages.map((m) => {
            const kind = m.mediaName ? mediaKind(m.mediaName) : null;
            const src = `/api/chat-exports/${chat.id}/media/${m.seq}`;
            return (
              <li key={m.seq} className={m.marked ? "bg-surface-2 px-4 py-3" : "px-4 py-3"}>
                <div className="flex items-start justify-between gap-3">
                  <p className="text-xs text-muted">{chatDate(m.sentAt)} · <span className="font-medium">{m.author ?? "Aviso do aplicativo"}</span></p>
                  {canWrite ? <MarkBox exportId={chat.id} seq={m.seq} marked={m.marked} /> : m.marked ? <span className="text-xs text-muted">Marcada</span> : null}
                </div>
                {m.body ? <p className="mt-1 whitespace-pre-wrap break-words text-sm">{m.body}</p> : null}
                {m.mediaName ? (
                  <div className="mt-1 space-y-1">
                    {!m.mediaEntry ? <p className="break-all text-xs text-muted">{m.mediaName} (não veio no arquivo enviado)</p> : null}
                    {m.mediaEntry && kind === "audio" ? <audio controls preload="none" src={src} className="max-w-full" aria-label={`Áudio ${m.mediaName}`} /> : null}
                    {m.mediaEntry ? <a href={src} target="_blank" rel="noreferrer" className="block break-all text-xs text-primary-text underline">{m.mediaName}</a> : null}
                  </div>
                ) : null}
                {m.transcript ? <p className="mt-1 text-sm"><span className="text-xs text-muted">Transcrição automática (conferir com o áudio): </span>{m.transcript}</p> : null}
              </li>
            );
          })}
        </ul>
      </Card>
      {data.pages > 1 ? (
        <nav aria-label="Páginas da conversa" className="mt-3 flex items-center justify-between text-sm">
          {data.page > 1 ? <Link href={href(data.page - 1)} className="underline">Anteriores</Link> : <span />}
          <span className="text-muted">Página {data.page} de {data.pages}</span>
          {data.page < data.pages ? <Link href={href(data.page + 1)} className="underline">Próximas</Link> : <span />}
        </nav>
      ) : null}
      {canWrite && (chat.uploadedById === ctx.userId || can(ctx, "organization:manage")) ? <div className="mt-6"><DeleteChatExport exportId={chat.id} clientId={chat.clientId} /></div> : null}
    </div>
  );
}
