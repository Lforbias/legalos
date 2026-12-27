/**
 * E-mail ↔ cliente e processo. O cliente sai do endereço (cadastro e contatos) quando serve a um só; o processo é
 * escolhido à mão, ou é o único do cliente. O endereço do remetente não comprova identidade.
 */
import { z } from "zod";
import { db } from "@/lib/db/client";
import { NotFoundError, ValidationError } from "@/lib/permissions/check";
import { assertCan, can, type TenantContext } from "@/server/context";
import { audit } from "./audit.service";
import { caseVisibility } from "./case.service";
import type { WhatsappMark } from "./history-whatsapp.service";

export async function clientIdForAddress(organizationId: string, address: string): Promise<string | null> {
  const email = address.trim().toLowerCase();
  if (!email) return null;
  const match = { equals: email, mode: "insensitive" as const };
  const found = await db.client.findMany({ where: { organizationId, deletedAt: null, OR: [{ email: match }, { contacts: { some: { email: match } } }] }, select: { id: true }, take: 2 });
  return found.length === 1 ? found[0]!.id : null;
}

type Thread = { id: string; subject: string; contact_email: string; client_id: string | null; case_id: string | null; total: number; received: number; last: Date };

/** Processos de cada cliente. Os sigilosos contam para a dúvida, mas só quem os vê recebe o nome. */
async function casesOf(ctx: TenantContext, clientIds: string[], extraIds: string[] = []) {
  const cases = await db.case.findMany({
    where: { organizationId: ctx.organizationId, deletedAt: null, OR: [{ id: { in: extraIds } }, { parties: { some: { clientId: { in: clientIds } } } }] },
    select: { id: true, title: true, number: true, parties: { where: { clientId: { in: clientIds } }, select: { clientId: true } } },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
  });
  const visible = new Set(can(ctx, "cases:read") ? (await db.case.findMany({ where: { AND: [{ id: { in: cases.map((c) => c.id) } }, caseVisibility(ctx)] }, select: { id: true } })).map((c) => c.id) : []);
  const ofClient = (clientId: string | null) => cases.filter((c) => c.parties.some((p) => p.clientId === clientId));
  return {
    all: (clientId: string | null) => ofClient(clientId).map((c) => c.id),
    options: (clientId: string | null) => ofClient(clientId).filter((c) => visible.has(c.id)).map((c) => ({ id: c.id, label: c.number ? `${c.title} (${c.number})` : c.title })),
    visible: (id: string) => visible.has(id),
  };
}

export type EmailEntry = { at: string; source: "E-mail"; title: string; detail: string; href: string; mark: WhatsappMark };

/** Uma entrada por assunto. Envio não confirmado e nota interna não entram. */
async function load(ctx: TenantContext, filter: { clientId: string } | { caseId: string }) {
  if (!can(ctx, "whatsapp:read")) return [];
  const org = ctx.organizationId;
  const clientId = "clientId" in filter ? filter.clientId : null;
  const caseId = "caseId" in filter ? filter.caseId : null;
  const threads = await db.$queryRaw<Thread[]>`
    SELECT t.id, t.subject, t.contact_email, t.client_id, t.case_id, count(*)::int AS total,
           count(*) FILTER (WHERE m.direction = 'IN')::int AS received, max(m.created_at) AS last
    FROM chat_email_conversations t
    JOIN chat_email_messages m ON m.conversation_id = t.id AND m.organization_id = t.organization_id AND m.status IN ('RECEIVED', 'SENT')
    WHERE t.organization_id = ${org}::uuid AND (
      t.client_id = ${clientId}::uuid OR t.case_id = ${caseId}::uuid
      OR (t.case_id IS NULL AND t.client_id IN (SELECT client_id FROM case_parties WHERE case_id = ${caseId}::uuid AND client_id IS NOT NULL)))
    GROUP BY t.id ORDER BY last DESC LIMIT 200`;
  const cases = await casesOf(ctx, [...new Set(threads.flatMap((t) => t.client_id ?? []))], threads.flatMap((t) => t.case_id ?? []));
  return threads.flatMap((t) => {
    const all = cases.all(t.client_id);
    const effective = t.case_id ?? (all.length === 1 ? all[0]! : null);
    // assunto de processo sigiloso não aparece para quem não é da equipe
    if (effective && !cases.visible(effective)) return [];
    const options = cases.options(t.client_id);
    const count = t.total === 1 ? "1 e-mail" : `${t.total} e-mails`;
    const entry: EmailEntry = {
      at: t.last.toISOString(), source: "E-mail", title: t.subject || "(sem assunto)", href: `/atendimento/email?c=${t.id}`,
      detail: `${count}, ${t.received} recebido(s), com ${t.contact_email}`,
      mark: { conversationId: t.id, refKey: "email", options, caseIds: effective ? [effective] : [] },
    };
    return [{ entry, effective, pending: !t.case_id && all.length > 1 }];
  });
}

export async function emailForCase(ctx: TenantContext, caseId: string): Promise<EmailEntry[]> {
  return (await load(ctx, { caseId })).filter((r) => r.effective === caseId).map((r) => r.entry);
}

export async function emailForClient(ctx: TenantContext, clientId: string) {
  const rows = await load(ctx, { clientId });
  return { entries: rows.map((r) => r.entry), pending: rows.filter((r) => r.pending).length };
}

async function threadLink(ctx: TenantContext, id: string) {
  const thread = (await db.$queryRaw<{ client_id: string | null; case_id: string | null }[]>`SELECT client_id, case_id FROM chat_email_conversations WHERE organization_id = ${ctx.organizationId}::uuid AND id = ${z.uuid().parse(id)}::uuid`)[0];
  if (!thread) throw new NotFoundError("Atendimento de e-mail não encontrado.");
  return thread;
}

export type EmailLink = { client: { id: string; name: string } | null; caseId: string | null; options: { id: string; label: string }[]; hidden: boolean };

export async function emailLink(ctx: TenantContext, conversationId: string): Promise<EmailLink> {
  assertCan(ctx, "whatsapp:read");
  assertCan(ctx, "clients:read");
  const t = await threadLink(ctx, conversationId);
  const client = t.client_id ? await db.client.findFirst({ where: { id: t.client_id, organizationId: ctx.organizationId, deletedAt: null }, select: { id: true, name: true } }) : null;
  const cases = await casesOf(ctx, client ? [client.id] : [], t.case_id ? [t.case_id] : []);
  const hidden = Boolean(t.case_id && !cases.visible(t.case_id));
  return { client, caseId: hidden ? null : t.case_id, options: cases.options(client?.id ?? null), hidden };
}

const linkSchema = z.object({ clientId: z.uuid().nullable(), caseId: z.uuid().nullable() });

/** Liga o assunto a um cliente e, se quiser, a um processo dele. */
export async function setEmailLink(ctx: TenantContext, conversationId: string, raw: unknown): Promise<void> {
  assertCan(ctx, "whatsapp:write");
  assertCan(ctx, "clients:read");
  const input = linkSchema.parse(raw);
  const org = ctx.organizationId;
  const current = await emailLink(ctx, conversationId);
  // quem não vê o processo ligado não pode tirá-lo de lá
  if (current.hidden) throw new NotFoundError("Atendimento de e-mail não encontrado.");
  if (input.clientId && !(await db.client.findFirst({ where: { id: input.clientId, organizationId: org, deletedAt: null }, select: { id: true } }))) throw new NotFoundError("Cliente não encontrado.");
  if (input.caseId) {
    assertCan(ctx, "cases:read");
    const allowed = (await casesOf(ctx, input.clientId ? [input.clientId] : [])).options(input.clientId);
    if (!allowed.some((c) => c.id === input.caseId)) throw new ValidationError("Esse processo não é deste cliente.");
  }
  await db.$transaction(async (tx) => {
    await tx.$executeRaw`UPDATE chat_email_conversations SET client_id = ${input.clientId}::uuid, case_id = ${input.caseId}::uuid WHERE organization_id = ${org}::uuid AND id = ${conversationId}::uuid`;
    await audit({ action: "chat.email.link", organizationId: org, userId: ctx.userId, resourceType: "chat_email_conversation", resourceId: conversationId, metadata: input, meta: ctx.meta }, tx);
  });
}

/** Do painel: só o processo, mantendo o cliente. */
export async function markEmailCase(ctx: TenantContext, conversationId: string, caseId: string | null): Promise<void> {
  const current = await emailLink(ctx, conversationId);
  await setEmailLink(ctx, conversationId, { clientId: current.client?.id ?? null, caseId });
}
