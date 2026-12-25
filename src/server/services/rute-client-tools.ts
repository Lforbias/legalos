import { z } from "zod";
import { db } from "@/lib/db/client";
import { NotFoundError } from "@/lib/permissions/check";
import { can } from "@/server/context";
import { caseVisibility } from "./case.service";
import { conversationVisibility } from "./chat-visibility";
import type { ToolDef } from "./rute-tools.service";

/**
 * O que pode ser dito ao CLIENTE de uma conversa sobre o processo dele. O filtro é o do Portal do Cliente
 * (processo compartilhado e em que o cliente é parte), sem processo sigiloso. Dos andamentos saem só os
 * movimentos do tribunal; nada escrito pela equipe (notas, títulos de audiência, valores, tarefas, prazos).
 */
const schema = z.object({ conversationId: z.uuid().optional() });
const TRIBUNAL = ["DATAJUD_MOVEMENT", "COURT_MOVEMENT"];

export const CLIENT_TOOLS: ToolDef[] = [{
  name: "atendimento_ao_cliente", title: "O que o cliente pode saber", scope: "read", permission: "whatsapp:read",
  description: "Sem conversationId: conversas de clientes vinculados que escreveram nas últimas 24 horas. Com conversationId: somente o que pode ser dito àquele cliente (processos compartilhados com ele no Portal, movimentos do tribunal e próximas audiências). Use para responder ao próprio cliente; nunca complete com outros dados do escritório.",
  input: { type: "object", properties: { conversationId: { type: "string", description: "UUID da conversa" } } },
  schema,
  run: async (ctx, raw) => {
    const { conversationId } = schema.parse(raw);
    const scope = { organizationId: ctx.organizationId, clientId: { not: null }, AND: [conversationVisibility(ctx)] };
    if (!conversationId) {
      const rows = await db.whatsappConversation.findMany({ where: { ...scope, lastInboundAt: { gte: new Date(Date.now() - 86_400_000) } }, orderBy: { lastInboundAt: "desc" }, take: 50, select: { id: true } });
      return { conversas: rows };
    }
    const conversation = await db.whatsappConversation.findFirst({ where: { ...scope, id: conversationId }, select: { clientId: true, caseId: true, client: { select: { name: true, deletedAt: true } } } });
    if (!conversation?.clientId || !conversation.client || conversation.client.deletedAt) throw new NotFoundError("Conversa sem cliente vinculado.");
    const cases = can(ctx, "cases:read") ? await db.case.findMany({
      where: {
        organizationId: ctx.organizationId, deletedAt: null, sharedWithPortal: true, confidential: false,
        parties: { some: { clientId: conversation.clientId } },
        ...(conversation.caseId ? { id: conversation.caseId } : {}),
        AND: [caseVisibility(ctx)],
      },
      orderBy: { updatedAt: "desc" }, take: 5,
      select: {
        number: true, title: true, court: true, courtUnit: true, status: true, phase: true, subject: true,
        events: { where: { source: "IMPORTED", kind: { in: TRIBUNAL } }, orderBy: { occurredAt: "desc" }, take: 8, select: { title: true, description: true, occurredAt: true } },
        agendaEvents: { where: { kind: "HEARING", deletedAt: null, completedAt: null, startsAt: { gte: new Date() } }, orderBy: { startsAt: "asc" }, take: 3, select: { startsAt: true, location: true } },
      },
    }) : [];
    const day = new Intl.DateTimeFormat("pt-BR", { timeZone: ctx.timezone, dateStyle: "short" });
    const moment = new Intl.DateTimeFormat("pt-BR", { timeZone: ctx.timezone, dateStyle: "short", timeStyle: "short" });
    const status = { ACTIVE: "em andamento", SUSPENDED: "suspenso", ARCHIVED: "arquivado", CLOSED: "encerrado" } as const;
    return {
      cliente: conversation.client.name.split(/\s+/)[0],
      processos: cases.map((c) => ({
        numero: c.number, titulo: c.title, tribunal: c.court, vara: c.courtUnit, assunto: c.subject, fase: c.phase, situacao: status[c.status],
        movimentos_do_tribunal: c.events.map((e) => ({ data: day.format(e.occurredAt), movimento: e.title, detalhe: e.description?.slice(0, 300) ?? null })),
        proximas_audiencias: c.agendaEvents.map((h) => ({ quando: moment.format(h.startsAt), local: h.location })),
      })),
    };
  },
}];
