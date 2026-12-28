import { db } from "@/lib/db/client";
import { ConflictError, NotFoundError, ValidationError } from "@/lib/permissions/check";
import { normalizeWaId } from "@/lib/whatsapp/phone";
import { sendTextSchema } from "@/modules/whatsapp/send-schema";
import { assertCan, can, type TenantContext } from "@/server/context";
import { audit } from "./audit.service";
import { getCase } from "./case.service";
import { sendMessage, startConversation } from "./whatsapp.service";

/**
 * 2.0-F6: "Enviar por WhatsApp" no processo, na ficha do cliente e nos aniversários.
 * NADA sai sozinho: o sistema só sugere um texto; uma pessoa lê, edita e clica em enviar. A mensagem sai pelo número do
 * escritório (LegalOS Chat), fica na conversa do cliente e vale a regra da janela de 24 horas da API oficial.
 * A auditoria guarda quem enviou, para quem e de onde (nunca o texto).
 */

export type ClientMessageTarget = {
  clientId: string;
  name: string;
  /** Preenchido quando o envio não é possível, com o motivo em português. */
  blockedReason: string | null;
  suggested: string;
};

const firstName = (n: string) => n.trim().split(/\s+/)[0] ?? n;

async function availability(ctx: TenantContext, phone: string | null): Promise<string | null> {
  if (!can(ctx, "whatsapp:write")) return "Seu perfil não permite enviar mensagens pelo WhatsApp.";
  if (!phone || !normalizeWaId(phone)) return "O cliente não tem telefone válido no cadastro.";
  const acc = await db.whatsappAccount.findFirst({ where: { organizationId: ctx.organizationId, isPrimary: true }, select: { enabled: true } });
  if (!acc?.enabled) return "O WhatsApp não está conectado/ligado neste escritório.";
  return null;
}

export function birthdayText(clientName: string, orgName: string): string {
  return `Olá, ${firstName(clientName)}! A equipe do ${orgName} deseja a você um feliz aniversário, com muita saúde e alegria. Um abraço!`;
}

/** Nome da ação sem número de processo (CNJ, número antigo ou qualquer sequência longa): o título é livre e costuma trazê-lo. */
export function clientActionName(title: string, numbers: (string | null)[] = []): string {
  let t = title;
  for (const n of numbers) if (n?.trim()) t = t.split(n.trim()).join(" ");
  t = t
    .replace(/\d{3,7}-?\d{2}\.?\d{4}\.?\d\.?\d{2}\.?\d{4}/g, " ")
    .replace(/\d[\d./-]{5,}\d/g, " ")
    .replace(/(?<!\p{L})(autos|processo)?\s*(n[º°]\.?|n\.º|n[uú]mero)(?!\p{L})/giu, " ")
    .replace(/\(\s*\)|\[\s*\]/g, " ")
    .replace(/\s+/g, " ")
    .replace(/^[\s\-–—:|/,.]+|[\s\-–—:|/,.]+$/g, "");
  return /^(processo|autos|caso)?$/i.test(t) ? "" : t;
}

export type CaseMessageInfo = {
  /** Nome da ação, já sem números. */
  action: string;
  judicial: boolean;
  status: "ACTIVE" | "SUSPENDED" | "ARCHIVED" | "CLOSED";
  phase: string | null;
  /** Só texto que um advogado aprovou para o cliente (andamento em linguagem simples). Nunca registro interno. */
  update: { text: string; date: string } | null;
  hearing: { date: string; time: string | null } | null;
};

const STATUS_TEXT: Record<CaseMessageInfo["status"], string> = { ACTIVE: "está em andamento", SUSPENDED: "está suspenso no momento", ARCHIVED: "está arquivado", CLOSED: "está encerrado" };

export function caseText(clientName: string, orgName: string, info: CaseMessageInfo): string {
  const thing = info.judicial ? "processo" : "caso";
  const parts = [
    `Olá, ${firstName(clientName)}! Aqui é da equipe do ${orgName}.`,
    `Sobre ${info.action ? `o seu ${thing} “${info.action}”` : `o seu ${thing}`}: ele ${STATUS_TEXT[info.status]}${info.phase?.trim() ? `, na fase de ${info.phase.trim()}` : ""}.`,
  ];
  if (info.update) parts.push(`Última novidade (${info.update.date}): ${info.update.text.trim().replace(/[.\s]*$/, "")}.`);
  if (info.status === "ACTIVE" || info.status === "SUSPENDED") {
    parts.push(info.hearing ? `Próximo passo: audiência em ${info.hearing.date}${info.hearing.time ? ` às ${info.hearing.time}` : ""}.` : "Ainda não há data marcada para o próximo passo; avisamos assim que houver.");
  }
  parts.push("Qualquer dúvida, é só responder esta mensagem.");
  return parts.join(" ");
}

/** Clientes do processo que podem receber mensagem, cada um com o texto sugerido. Respeita a visibilidade do processo. */
export async function caseMessageTargets(ctx: TenantContext, caseId: string, orgName: string): Promise<ClientMessageTarget[]> {
  if (!can(ctx, "whatsapp:write") || !can(ctx, "clients:read")) return [];
  const c = await getCase(ctx, caseId);
  const ids = [...new Set(c.parties.filter((p) => p.isOurClient && p.clientId).map((p) => p.clientId!))];
  if (!ids.length) return [];
  const clients = await db.client.findMany({ where: { id: { in: ids }, organizationId: ctx.organizationId, deletedAt: null }, select: { id: true, name: true, phone: true } });
  const [update, hearings] = await Promise.all([
    db.portalUpdate.findFirst({ where: { caseId, organizationId: ctx.organizationId, status: "APPROVED" }, orderBy: { approvedAt: "desc" }, select: { plainText: true, approvedAt: true, createdAt: true } }),
    db.agendaEvent.findMany({ where: { caseId, organizationId: ctx.organizationId, deletedAt: null, kind: "HEARING", outcome: null, status: { notIn: ["DONE", "CANCELED"] }, startsAt: { gte: new Date() } }, orderBy: { startsAt: "asc" }, take: 20, select: { startsAt: true, allDay: true, clientId: true } }),
  ]);
  const date = (d: Date) => new Intl.DateTimeFormat("pt-BR", { timeZone: ctx.timezone, dateStyle: "short" }).format(d);
  const base = {
    action: clientActionName(c.title, [c.number, c.legacyNumber]),
    judicial: Boolean(c.number),
    status: c.status,
    phase: c.phase,
    update: update ? { text: update.plainText, date: date(update.approvedAt ?? update.createdAt) } : null,
  };
  const out: ClientMessageTarget[] = [];
  for (const cl of clients) {
    // audiência marcada para outro cliente do mesmo processo não entra na mensagem deste
    const h = hearings.find((e) => !e.clientId || e.clientId === cl.id);
    const hearing = h ? { date: date(h.startsAt), time: h.allDay ? null : new Intl.DateTimeFormat("pt-BR", { timeZone: ctx.timezone, timeStyle: "short" }).format(h.startsAt) } : null;
    out.push({ clientId: cl.id, name: cl.name, blockedReason: await availability(ctx, cl.phone), suggested: caseText(cl.name, orgName, { ...base, hearing }) });
  }
  return out;
}

export async function clientMessageTarget(ctx: TenantContext, clientId: string, orgName: string, kind: "birthday" | "generic" = "generic"): Promise<ClientMessageTarget | null> {
  if (!can(ctx, "whatsapp:write") || !can(ctx, "clients:read")) return null;
  const cl = await db.client.findFirst({ where: { id: clientId, organizationId: ctx.organizationId, deletedAt: null }, select: { id: true, name: true, phone: true } });
  if (!cl) return null;
  return { clientId: cl.id, name: cl.name, blockedReason: await availability(ctx, cl.phone), suggested: kind === "birthday" ? birthdayText(cl.name, orgName) : `Olá, ${firstName(cl.name)}! Aqui é da equipe do ${orgName}. ` };
}

export type SendSource = "case" | "client" | "birthday" | "task" | "pending";

export async function sendToClient(ctx: TenantContext, raw: unknown, source: SendSource = "client") {
  assertCan(ctx, "whatsapp:write");
  assertCan(ctx, "clients:read");
  const p = sendTextSchema.safeParse(raw);
  if (!p.success) throw new ValidationError("Corrija a mensagem.", { text: [p.error.issues[0]?.message ?? "Mensagem inválida."] });
  const cl = await db.client.findFirst({ where: { id: p.data.clientId, organizationId: ctx.organizationId, deletedAt: null }, select: { id: true, phone: true } });
  if (!cl) throw new NotFoundError("Cliente não encontrado.");
  if (p.data.caseId) await getCase(ctx, p.data.caseId); // confere visibilidade do processo
  const why = await availability(ctx, cl.phone);
  if (why) throw new ConflictError(why);
  const conv = await startConversation(ctx, { phone: cl.phone!, clientId: cl.id });
  if (p.data.caseId) await db.whatsappConversation.updateMany({ where: { id: conv.id, organizationId: ctx.organizationId, caseId: null }, data: { caseId: p.data.caseId } }).catch(() => undefined);
  const r = await sendMessage(ctx, conv.id, p.data.text);
  await audit({ action: "whatsapp.send_to_client", organizationId: ctx.organizationId, userId: ctx.userId, resourceType: "client", resourceId: cl.id, metadata: { source, status: r.status, caseId: p.data.caseId ?? null }, meta: ctx.meta });
  return { conversationId: conv.id, status: r.status, error: r.error };
}
