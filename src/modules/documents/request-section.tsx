import { db } from "@/lib/db/client";
import { can, type TenantContext } from "@/server/context";
import { listCasesForClient } from "@/server/services/case.service";
import { listRequests } from "@/server/services/document-request.service";
import { DocumentRequestsPanel } from "./request-ui";

export async function DocumentRequestsSection({ ctx, clientId, orgName }: { ctx: TenantContext; clientId: string; orgName: string }) {
  if (!can(ctx, "clients:read")) return null;
  const [data, lists, cases] = await Promise.all([
    listRequests(ctx, clientId, orgName),
    // as mesmas listas de documentos do Atendimento (Configurações → Checklists)
    db.whatsappChecklist.findMany({ where: { organizationId: ctx.organizationId, active: true }, orderBy: { title: "asc" }, select: { id: true, title: true, items: true } }),
    can(ctx, "cases:read") ? listCasesForClient(ctx, clientId) : [],
  ]);
  const when = new Intl.DateTimeFormat("pt-BR", { timeZone: ctx.timezone, dateStyle: "short", timeStyle: "short" });
  return (
    <DocumentRequestsPanel
      clientId={clientId}
      lists={lists}
      cases={cases.map((c) => ({ id: c.id, title: c.title }))}
      received={data.received.map((m) => ({ ...m, at: m.at.toISOString() }))}
      officeEnabled={data.officeEnabled}
      perms={{ write: can(ctx, "clients:write"), file: can(ctx, "documents:write") && can(ctx, "clients:write"), remind: can(ctx, "clients:write") && can(ctx, "whatsapp:write") }}
      requests={data.requests.map((r) => ({
        id: r.id, title: r.title, remindEnabled: r.remindEnabled, done: r.done, missing: r.missing, items: r.items, charge: r.charge,
        info: [
          r.lastReminderAt ? `Último lembrete: ${when.format(r.lastReminderAt)}.` : null,
          r.remindEnabled && r.remindersSent >= data.maxReminders ? `Chegou ao máximo de ${data.maxReminders} lembretes automáticos: ligue para o cliente.` : null,
          r.lastSkipReason ? `Não enviado: ${r.lastSkipReason}.` : null,
        ].filter(Boolean).join(" ") || null,
      }))}
    />
  );
}
