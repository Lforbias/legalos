import { randomUUID } from "node:crypto";
import { z } from "zod";
import { db } from "@/lib/db/client";
import { isYmd } from "@/lib/dates/ymd";
import { suggestPlain } from "@/lib/portal/plain-language";
import { ConflictError, ForbiddenError, NotFoundError, ValidationError } from "@/lib/permissions/check";
import type { PermissionKey } from "@/lib/permissions/catalog";
import type { TenantContext } from "@/server/context";
import { assertCaseVisible } from "./case.service";
import { getClient } from "./client.service";
import { loadChannelForMember } from "./cowork-channel.service";
import { createMeeting, getMeeting, saveMinutes } from "./cowork-meeting.service";
import { sendMessage } from "./cowork-message.service";
import { syncCaseFromDatajud } from "./datajud.service";
import { createClientPending, draftPortalUpdate, replyToClient, setPendingStatus } from "./portal-plus.service";

/**
 * Operações dos setores que estavam vazios no MCP Central: Cowork, Portal do cliente e Portal público (DataJud).
 * Seguem o mesmo contrato de rute-full-operations: viram propostas `propor_*` e só gravam quando uma pessoa aprova.
 * Nenhuma delas tem ação direta (escopo execute): tudo que chega ao cliente ou fala em nome de alguém da equipe
 * passa por confirmação humana.
 */

const text = (n: number) => z.string().trim().max(n);
const date = z.string().refine(isYmd, "Use AAAA-MM-DD.");
const optionalId = z.uuid().or(z.literal(""));
const time = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, "Use HH:MM.");
const target = { targetTitle: text(200).optional() };

export const SECTOR_OPERATION_KINDS = {
  COWORK_MESSAGE: { label: "Enviar mensagem interna no Cowork", risk: "LOW", permission: "cowork:write" },
  COWORK_MEETING_CREATE: { label: "Agendar reunião interna (Cowork)", risk: "LOW", permission: "cowork:meetings" },
  COWORK_MINUTES: { label: "Registrar ata e decisões da reunião", risk: "LOW", permission: "cowork:read" },
  PORTAL_UPDATE_DRAFT: { label: "Rascunho de andamento em linguagem simples (portal do cliente)", risk: "LOW", permission: "cases:write" },
  PORTAL_PENDING_CREATE: { label: "Criar pendência para o cliente no portal", risk: "HIGH", permission: "clients:write" },
  PORTAL_PENDING_STATUS: { label: "Alterar situação de pendência do cliente", risk: "LOW", permission: "clients:write" },
  PORTAL_REPLY: { label: "Responder ao cliente pelo portal", risk: "HIGH", permission: "clients:write" },
  DATAJUD_SYNC: { label: "Importar andamentos públicos do DataJud", risk: "LOW", permission: "cases:write" },
} as const satisfies Record<string, { label: string; risk: "LOW" | "HIGH"; permission: PermissionKey }>;
export type SectorOperationKind = keyof typeof SECTOR_OPERATION_KINDS;
export const isSectorOperation = (k: string): k is SectorOperationKind => Object.hasOwn(SECTOR_OPERATION_KINDS, k);

export const SECTOR_OPERATION_SCHEMAS = {
  COWORK_MESSAGE: z.object({ channelId: z.uuid(), body: text(4000).min(1), parentId: optionalId.default(""), ...target }),
  COWORK_MEETING_CREATE: z.object({
    title: text(200).min(3), description: text(4000).default(""), date, startTime: time, endTime: time.or(z.literal("")).default(""),
    participantIds: z.array(z.uuid()).max(100).default([]), channelId: optionalId.default(""), caseId: optionalId.default(""), addToAgenda: z.boolean().default(true),
  }).refine((v) => !v.endTime || v.endTime > v.startTime, { message: "O término deve ser depois do início.", path: ["endTime"] }),
  COWORK_MINUTES: z.object({ meetingId: z.uuid(), minutes: text(20_000).default(""), decisions: text(10_000).default(""), ...target })
    .refine((v) => v.minutes || v.decisions, "Informe a ata ou as decisões."),
  PORTAL_UPDATE_DRAFT: z.object({ caseId: z.uuid(), originalText: text(4000).min(3), plainText: text(2000).default("") }),
  PORTAL_PENDING_CREATE: z.object({ clientId: z.uuid(), caseId: optionalId.default(""), title: text(160).min(3), description: text(1000).default(""), dueDate: date.or(z.literal("")).default(""), ...target }),
  PORTAL_PENDING_STATUS: z.object({ pendingId: z.uuid(), status: z.enum(["DONE", "CANCELED", "OPEN"]), ...target }),
  PORTAL_REPLY: z.object({ clientId: z.uuid(), body: text(3000).min(2), ...target }),
  DATAJUD_SYNC: z.object({ caseId: z.uuid(), ...target }),
} satisfies Record<SectorOperationKind, z.ZodType>;

/** Alvos que não podem ser trocados ao editar a proposta (troque criando outra). */
export const SECTOR_TARGET_FIELDS = ["channelId", "meetingId", "pendingId"];

async function portalReady(ctx: TenantContext, clientId: string) {
  const c = await getClient(ctx, clientId);
  const account = await db.portalAccount.findFirst({ where: { organizationId: ctx.organizationId, clientId: c.id, revokedAt: null }, select: { id: true } });
  if (!account) throw new ValidationError("Este cliente não tem acesso ativo ao portal. Convide-o pela ficha do cliente antes.");
  return c;
}

export async function prepareSectorOperation(ctx: TenantContext, kind: SectorOperationKind, p: Record<string, unknown>): Promise<{ caseId?: string | null; clientId?: string | null }> {
  switch (kind) {
    case "COWORK_MESSAGE": {
      const ch = await loadChannelForMember(ctx, p.channelId as string, { write: true });
      if (ch.archivedAt) throw new ConflictError("A conversa está arquivada.");
      if (p.parentId) {
        const root = await db.coworkMessage.findFirst({ where: { id: p.parentId as string, channelId: ch.id, organizationId: ctx.organizationId, parentId: null, deletedAt: null }, select: { id: true } });
        if (!root) throw new NotFoundError("Mensagem principal da thread não encontrada nesta conversa.");
      }
      p.targetTitle = (ch.name || (ch.kind === "DIRECT" ? "Conversa direta" : "Grupo")).slice(0, 200);
      return { caseId: ch.caseId };
    }
    case "COWORK_MEETING_CREATE": {
      if (p.channelId) await loadChannelForMember(ctx, p.channelId as string, { write: true });
      return { caseId: (p.caseId as string) || null };
    }
    case "COWORK_MINUTES": {
      const m = await getMeeting(ctx, p.meetingId as string);
      if (!m.canAdmin) throw new ForbiddenError("Só o anfitrião ou quem administra reuniões registra a ata.");
      if (m.status === "CANCELED") throw new ConflictError("Reunião cancelada.");
      p.targetTitle = `${m.title} (${m.date} ${m.startTime})${m.minutes || m.decisions ? " — substitui a ata atual" : ""}`.slice(0, 200);
      return { caseId: m.case?.id ?? null };
    }
    case "PORTAL_UPDATE_DRAFT": {
      await assertCaseVisible(ctx, p.caseId as string);
      if (!p.plainText && !suggestPlain(p.originalText as string)) throw new ValidationError("Não há modelo automático para esse andamento. Envie também plainText, já em linguagem simples.");
      return { caseId: p.caseId as string };
    }
    case "PORTAL_PENDING_CREATE": {
      const c = await portalReady(ctx, p.clientId as string);
      p.targetTitle = c.name;
      return { clientId: c.id, caseId: (p.caseId as string) || null };
    }
    case "PORTAL_PENDING_STATUS": {
      const row = await db.clientPending.findFirst({ where: { id: p.pendingId as string, organizationId: ctx.organizationId }, select: { title: true, status: true, clientId: true, caseId: true } });
      if (!row) throw new NotFoundError("Pendência não encontrada.");
      if (row.status === p.status) throw new ConflictError("A pendência já está nessa situação.");
      p.targetTitle = row.title;
      return { clientId: row.clientId, caseId: row.caseId };
    }
    case "PORTAL_REPLY": {
      const c = await portalReady(ctx, p.clientId as string);
      p.targetTitle = c.name;
      return { clientId: c.id };
    }
    case "DATAJUD_SYNC": {
      await assertCaseVisible(ctx, p.caseId as string);
      const c = await db.case.findFirst({ where: { id: p.caseId as string, organizationId: ctx.organizationId, deletedAt: null }, select: { title: true, number: true, confidential: true } });
      if (!c) throw new NotFoundError("Processo não encontrado.");
      if (c.confidential) throw new ValidationError("Processos sigilosos não são consultados em serviços externos.");
      if (!c.number) throw new ValidationError("O processo não tem número CNJ.");
      const org = await db.organization.findUnique({ where: { id: ctx.organizationId }, select: { datajudEnabled: true } });
      if (!org?.datajudEnabled) throw new ConflictError("A consulta ao DataJud está desligada neste escritório.");
      p.targetTitle = `${c.title} (${c.number})`.slice(0, 200);
      return { caseId: p.caseId as string };
    }
  }
}

export async function executeSectorOperation(ctx: TenantContext, kind: SectorOperationKind, p: Record<string, unknown>): Promise<{ type: string; id: string }> {
  switch (kind) {
    case "COWORK_MESSAGE": {
      const m = await sendMessage(ctx, p.channelId as string, { body: p.body as string, parentId: (p.parentId as string) || null, clientNonce: randomUUID().replace(/-/g, "") });
      return { type: "cowork_message", id: m.id };
    }
    case "COWORK_MEETING_CREATE": {
      const m = await createMeeting(ctx, {
        title: p.title as string, description: p.description as string, date: p.date as string, startTime: p.startTime as string, endTime: p.endTime as string,
        participantIds: p.participantIds as string[], channelId: p.channelId as string, caseId: p.caseId as string, addToAgenda: p.addToAgenda as boolean,
        requestKey: randomUUID().replace(/-/g, ""),
      });
      return { type: "cowork_meeting", id: m.id };
    }
    case "COWORK_MINUTES": {
      await saveMinutes(ctx, p.meetingId as string, { minutes: p.minutes as string, decisions: p.decisions as string });
      return { type: "cowork_meeting", id: p.meetingId as string };
    }
    case "PORTAL_UPDATE_DRAFT": {
      const r = await draftPortalUpdate(ctx, p.caseId as string, { originalText: p.originalText as string, plainText: (p.plainText as string) || undefined });
      return { type: "portal_update", id: r.id };
    }
    case "PORTAL_PENDING_CREATE": {
      await portalReady(ctx, p.clientId as string);
      const r = await createClientPending(ctx, { clientId: p.clientId as string, caseId: (p.caseId as string) || null, title: p.title as string, description: p.description as string, dueDate: (p.dueDate as string) || null });
      return { type: "client_pending", id: r.id };
    }
    case "PORTAL_PENDING_STATUS": {
      await setPendingStatus(ctx, p.pendingId as string, p.status as "DONE");
      return { type: "client_pending", id: p.pendingId as string };
    }
    case "PORTAL_REPLY": {
      await portalReady(ctx, p.clientId as string);
      const r = await replyToClient(ctx, p.clientId as string, p.body as string);
      return { type: "portal_message", id: r.id };
    }
    case "DATAJUD_SYNC": {
      await syncCaseFromDatajud(ctx, p.caseId as string);
      return { type: "case", id: p.caseId as string };
    }
  }
}
