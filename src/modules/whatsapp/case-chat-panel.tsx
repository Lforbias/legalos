import Link from "next/link";
import { MessageSquare } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Card, CardBody } from "@/components/ui/card";
import { formatDateTime } from "@/lib/dates/format";
import { formatWaId } from "@/lib/whatsapp/phone";
import { can, type TenantContext } from "@/server/context";
import { getAccount, listQuickReplies, listTemplatesLocal } from "@/server/services/whatsapp-account.service";
import { conversationsOfCase } from "@/server/services/chat-links.service";
import { openConversation } from "@/server/services/whatsapp.service";
import { AutoRefresh } from "./auto-refresh";
import { ChatPane } from "./chat-pane";
import { LinkProcessButton } from "./link-process-button";

export async function CaseChatPanel({
  ctx, caseId, selectedConversationId,
}: { ctx: TenantContext; caseId: string; selectedConversationId?: string }) {
  const rows = await conversationsOfCase(ctx, caseId);
  const selected = rows.find((row) => row.id === selectedConversationId) ?? null;
  // A aba do processo se atualiza sozinha: olhar aqui não zera as não lidas nem manda "visualizado". Responder zera.
  const opened = selected ? await openConversation(ctx, selected.id, { markRead: false }).catch(() => null) : null;
  const account = opened ? await getAccount(ctx) : null;
  const canWrite = Boolean(account?.enabled && can(ctx, "whatsapp:write"));
  const [quick, templates] = opened && canWrite
    ? await Promise.all([
        listQuickReplies(ctx),
        opened.conversation.windowOpen ? Promise.resolve([]) : listTemplatesLocal(ctx),
      ])
    : [[], []];

  return (
    <div className="grid min-h-[34rem] gap-4 lg:grid-cols-[minmax(16rem,0.34fr)_minmax(0,0.66fr)]">
      <Card className="min-w-0 overflow-hidden">
        <CardBody className="p-2">
          {rows.length === 0 ? (
            <div className="flex min-h-52 flex-col items-center justify-center gap-2 p-5 text-center">
              <MessageSquare className="h-7 w-7 text-muted" aria-hidden />
              <p className="text-sm font-medium">Nenhuma conversa vinculada</p>
              <p className="text-xs text-muted">Quando uma conversa do WhatsApp for vinculada a este processo, ela aparecerá aqui.</p>
              {can(ctx, "whatsapp:read") ? <Link href="/atendimento" className="mt-1 text-xs text-primary-text hover:underline">Abrir Atendimento</Link> : null}
            </div>
          ) : (
            <ul className="space-y-1" aria-label="Conversas vinculadas ao processo">
              {rows.map((row) => {
                const href = `/processos/${caseId}?conversa=${encodeURIComponent(row.id)}`;
                const isSelected = row.id === selected?.id;
                return (
                  <li key={row.id}>
                    <Link href={href} scroll={false} aria-current={isSelected ? "page" : undefined} className={`block rounded-lg border p-3 text-sm ${isSelected ? "border-primary bg-info-bg" : "border-transparent hover:bg-surface-2"}`}>
                      <div className="flex items-center justify-between gap-2">
                        <span className="truncate font-medium">{row.contactName ?? formatWaId(row.waId)}</span>
                        {row.unreadCount > 0 ? <Badge tone="info">{row.unreadCount}</Badge> : row.status !== "OPEN" ? <Badge>Encerrada</Badge> : null}
                      </div>
                      <p className="mt-1 truncate text-xs text-muted">{row.lastPreview ?? "Sem mensagens"}</p>
                      <div className="mt-1 flex justify-between gap-2 text-[11px] text-muted">
                        <span className="truncate">{row.assignedTo?.name ?? "Sem responsável"}</span>
                        <span className="shrink-0">{row.lastMessageAt ? formatDateTime(row.lastMessageAt, ctx.timezone) : ""}</span>
                      </div>
                    </Link>
                  </li>
                );
              })}
            </ul>
          )}
        </CardBody>
      </Card>

      <Card className="min-w-0 overflow-hidden">
        {opened ? (
          <div className="h-[min(72vh,52rem)] min-h-[34rem]">
            <AutoRefresh />
            {!opened.conversation.caseLinks.some(({ case: linkedCase }) => linkedCase.id === caseId) && opened.conversation.case?.id !== caseId ? (
              <LinkProcessButton conversationId={opened.conversation.id} caseId={caseId} />
            ) : null}
            <ChatPane
              key={opened.conversation.id}
              historyCursor={opened.historyCursor}
              embedded
              timeZone={ctx.timezone}
              chat={{
                id: opened.conversation.id,
                profilePhoto: opened.conversation.account.provider === "QR",
                title: opened.conversation.client?.name ?? opened.conversation.contactName ?? formatWaId(opened.conversation.waId),
                phone: formatWaId(opened.conversation.waId),
                canSyncTemplates: can(ctx, "whatsapp:manage"),
                status: opened.conversation.status,
                serviceStatus: opened.conversation.serviceStatus,
                client: opened.conversation.client,
                case: opened.conversation.case,
                cases: opened.conversation.caseLinks.map(({ case: linkedCase }) => linkedCase),
                actionCaseId: caseId,
                lead: opened.conversation.lead,
                can: {
                  cases: can(ctx, "cases:read"), tasks: can(ctx, "tasks:write"),
                  events: can(ctx, "deadlines:write") || can(ctx, "tasks:write"),
                  deadlines: can(ctx, "deadlines:write"), leads: can(ctx, "crm:write"),
                  documents: can(ctx, "documents:write"),
                },
                assignedToId: opened.conversation.assignedTo?.id ?? null,
                queueId: opened.conversation.queue?.id ?? null,
                blocked: opened.conversation.blocked,
                windowOpen: opened.conversation.windowOpen,
                windowClosesAt: opened.conversation.windowClosesAt?.toISOString() ?? null,
                canWrite,
                canLinkClient: can(ctx, "clients:read"),
                me: ctx.userId,
              }}
              messages={opened.messages.map((message) => ({
                id: message.id, direction: message.direction as "IN" | "OUT" | "NOTE", type: message.type,
                body: message.body, mediaMime: message.mediaMime, mediaName: message.mediaName,
                hasMedia: message.hasMedia, mediaPending: message.mediaPending, archived: message.archived, status: message.status, error: message.error,
                automatic: message.automatic, historical: message.historical,
                createdAt: message.createdAt.toISOString(), authorName: message.author?.name ?? null,
                editedBody: message.editedBody, editedAt: message.editedAt, deletedAt: message.deletedAt, reactions: message.reactions, replyTo: message.replyTo,
              }))}
              team={[]}
              quick={quick}
              templates={templates.map(({ id, name, language, body, variableCount }) => ({ id, name, language, body, variableCount }))}
            />
          </div>
        ) : (
          <CardBody className="flex h-full min-h-[34rem] flex-col items-center justify-center gap-2 p-6 text-center">
            <MessageSquare className="h-8 w-8 text-muted" aria-hidden />
            <p className="text-sm font-medium">WhatsApp do processo</p>
            <p className="max-w-sm text-xs text-muted">{rows.length ? "Selecione uma conversa à esquerda para abrir o histórico e responder sem sair do processo." : "As conversas do processo aparecerão aqui quando forem vinculadas."}</p>
          </CardBody>
        )}
      </Card>
    </div>
  );
}
