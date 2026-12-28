import Link from "next/link";
import { Badge } from "@/components/ui/badge";
import { buttonVariants } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { formatDateTime } from "@/lib/dates/format";
import { byDueDate, dueOf } from "@/lib/notifications/due";
import { listNotifications, syncDueNotifications, unreadCount } from "@/server/services/notification.service";
import type { TenantContext } from "@/server/context";
import { MarkAllReadButton } from "./mark-all-read";
import { NotificationLink } from "./notification-link";

/** Aba "Para mim" da Central de alertas: os avisos dirigidos à pessoa (antiga tela Notificações). */
export async function NotificationsForMe({ ctx, timeZone, n, unreadOnly }: { ctx: TenantContext; timeZone: string; n?: string; unreadOnly: boolean }) {
  const take = Math.min(Math.max(Number(n) || 100, 100), 2000);
  await syncDueNotifications(ctx, new Date(), true).catch(() => 0);
  const [list, unread] = await Promise.all([listNotifications(ctx, { take, unreadOnly }), unreadCount(ctx)]);
  const items = byDueDate(list);
  const more = items.length >= take && take < 2000;
  const href = (query: string) => `/alertas?aba=mim${query}`;
  return (
    <div data-testid="notifications-list">
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <p className="text-xs text-muted">Avisos de prazos, tarefas e atribuições para você neste escritório.</p>
        <div className="flex flex-wrap items-center gap-3">
          <Link href={href(unreadOnly ? "" : "&nao_lidas=1")} className="text-sm text-primary-text underline">{unreadOnly ? "Ver todas" : "Só não lidas"}</Link>
          {unread > 0 ? <MarkAllReadButton /> : null}
        </div>
      </div>
      {items.length === 0 ? (
        <Card className="p-10 text-center text-sm text-muted">{unreadOnly ? "Nenhuma notificação não lida." : "Nenhuma notificação por enquanto."}</Card>
      ) : (
        <ul className="divide-y divide-border rounded-lg border border-border bg-surface">
          {items.map((item) => (
            <li key={item.id} className="flex flex-wrap items-start gap-2 px-4 py-3 text-sm">
              <div className="min-w-0 flex-1">
                <p className={item.readAt ? "text-muted" : "font-medium"}>
                  {item.link ? <NotificationLink id={item.id} read={!!item.readAt} href={item.link} className="hover:underline">{item.title}</NotificationLink> : item.title}
                </p>
                {item.body ? <p className="mt-0.5 text-xs text-muted">{item.body}</p> : null}
                <p className="mt-0.5 text-[11px] text-muted">{formatDateTime(item.createdAt, timeZone)}</p>
              </div>
              {item.link && dueOf(item) ? <NotificationLink id={item.id} read={!!item.readAt} href={item.link} className={buttonVariants({ size: "sm", variant: "secondary" })}>{item.kind.startsWith("task.") ? "Abrir tarefa" : "Abrir prazo"}</NotificationLink> : null}
              {!item.readAt ? <Badge tone="info">Nova</Badge> : null}
            </li>
          ))}
        </ul>
      )}
      {more ? <p className="mt-4 text-center"><Link href={href(`&n=${take + 100}${unreadOnly ? "&nao_lidas=1" : ""}`)} scroll={false} className={buttonVariants({ variant: "secondary" })}>Ver mais antigas</Link></p> : null}
    </div>
  );
}
