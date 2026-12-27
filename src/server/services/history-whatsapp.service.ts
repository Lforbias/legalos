/**
 * WhatsApp na "Linha completa": uma entrada por dia e por conversa, e uma por ligação.
 *
 * A mensagem não diz de qual processo se fala. Quando só há um processo possível (os ligados à conversa mais os do
 * cliente dela), a entrada vai para ele sozinha; quando há mais, fica só na linha do cliente até alguém marcar.
 */
import { Prisma } from "@prisma/client";
import { z } from "zod";
import { db } from "@/lib/db/client";
import { NotFoundError, ValidationError } from "@/lib/permissions/check";
import { assertCan, can, type TenantContext } from "@/server/context";
import { audit } from "./audit.service";
import { caseVisibility } from "./case.service";
import { conversationVisibility } from "./chat-visibility";

const MAX_DAYS = 200;
const MAX_CALLS = 200;
const REF_KEY = /^(day:\d{4}-\d{2}-\d{2}|call:[0-9a-f-]{36})$/;

export type CaseOption = { id: string; label: string };
export type WhatsappMark = { conversationId: string; refKey: string; options: CaseOption[]; caseIds: string[] };
export type WhatsappEntry = { at: string; source: "WhatsApp" | "Ligação"; title: string; detail?: string; href: string; mark: WhatsappMark };

const conversationSelect = { id: true, clientId: true, contactName: true, waId: true, caseId: true, caseLinks: { select: { caseId: true } } } satisfies Prisma.WhatsappConversationSelect;
type Conversation = Prisma.WhatsappConversationGetPayload<{ select: typeof conversationSelect }>;

/** Processos possíveis de cada conversa. Os sigilosos contam para a dúvida, mas só quem os vê recebe o nome. */
async function candidatesFor(ctx: TenantContext, conversations: Conversation[]) {
  const org = ctx.organizationId;
  const clientIds = [...new Set(conversations.map((c) => c.clientId).filter((id): id is string => Boolean(id)))];
  const linked = [...new Set(conversations.flatMap((c) => [c.caseId, ...c.caseLinks.map((l) => l.caseId)]).filter((id): id is string => Boolean(id)))];
  const cases = await db.case.findMany({
    where: { organizationId: org, deletedAt: null, OR: [{ id: { in: linked } }, { parties: { some: { clientId: { in: clientIds } } } }] },
    select: { id: true, title: true, number: true, parties: { where: { clientId: { in: clientIds } }, select: { clientId: true } } },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
  });
  const visible = new Set((await db.case.findMany({ where: { AND: [{ id: { in: cases.map((c) => c.id) } }, caseVisibility(ctx)] }, select: { id: true } })).map((c) => c.id));
  return new Map(
    conversations.map((conv) => {
      const mine = cases.filter((k) => k.id === conv.caseId || conv.caseLinks.some((l) => l.caseId === k.id) || (conv.clientId && k.parties.some((p) => p.clientId === conv.clientId)));
      return [conv.id, { all: mine.map((k) => k.id), options: mine.filter((k) => visible.has(k.id)).map((k) => ({ id: k.id, label: k.number ? `${k.title} (${k.number})` : k.title })) }] as const;
    }),
  );
}

type Raw = Omit<WhatsappEntry, "mark"> & { conversationId: string; refKey: string };

async function entries(ctx: TenantContext, conversations: Conversation[]): Promise<Raw[]> {
  if (!conversations.length) return [];
  const org = ctx.organizationId;
  const ids = conversations.map((c) => c.id);
  const names = new Map(conversations.map((c) => [c.id, c.contactName || c.waId]));
  const [days, calls] = await Promise.all([
    db.$queryRaw<{ conversationId: string; day: string; total: number; audios: number; files: number; last: Date }[]>`
      SELECT conversation_id AS "conversationId", to_char(created_at AT TIME ZONE ${ctx.timezone}, 'YYYY-MM-DD') AS day,
             count(*)::int AS total, count(*) FILTER (WHERE type = 'audio')::int AS audios,
             count(*) FILTER (WHERE type IN ('image', 'video', 'document'))::int AS files, max(created_at) AS last
      FROM whatsapp_messages
      WHERE organization_id = ${org}::uuid AND conversation_id IN (${Prisma.join(ids.map((id) => Prisma.sql`${id}::uuid`))})
        AND direction IN ('IN', 'OUT') AND type <> 'call' AND deleted_at IS NULL
      GROUP BY 1, 2 ORDER BY last DESC LIMIT ${MAX_DAYS}`,
    db.whatsappMessage.findMany({ where: { organizationId: org, conversationId: { in: ids }, type: "call", deletedAt: null }, orderBy: { createdAt: "desc" }, take: MAX_CALLS, select: { id: true, conversationId: true, body: true, createdAt: true } }),
  ]);
  const count = (n: number, one: string, many: string) => (n ? `${n} ${n === 1 ? one : many}` : null);
  return [
    ...days.map((d): Raw => ({
      at: d.last.toISOString(), source: "WhatsApp", conversationId: d.conversationId, refKey: `day:${d.day}`, href: `/atendimento?c=${d.conversationId}`,
      title: [count(d.total, "mensagem", "mensagens"), count(d.audios, "áudio", "áudios"), count(d.files, "arquivo", "arquivos")].filter(Boolean).join(", "),
      detail: `Conversa com ${names.get(d.conversationId)}`,
    })),
    ...calls.map((c): Raw => ({ at: c.createdAt.toISOString(), source: "Ligação", conversationId: c.conversationId, refKey: `call:${c.id}`, href: `/atendimento?c=${c.conversationId}`, title: c.body || "Ligação", detail: `Conversa com ${names.get(c.conversationId)}` })),
  ];
}

async function marksFor(organizationId: string, conversationIds: string[]) {
  const rows = await db.whatsappHistoryMark.findMany({ where: { organizationId, conversationId: { in: conversationIds } }, select: { conversationId: true, refKey: true, caseId: true } });
  const map = new Map<string, string[]>();
  for (const r of rows) map.set(`${r.conversationId}|${r.refKey}`, [...(map.get(`${r.conversationId}|${r.refKey}`) ?? []), r.caseId]);
  return map;
}

async function load(ctx: TenantContext, where: Prisma.WhatsappConversationWhereInput) {
  if (!can(ctx, "whatsapp:read")) return [];
  const conversations = await db.whatsappConversation.findMany({ where: { AND: [{ organizationId: ctx.organizationId }, where, conversationVisibility(ctx)] }, select: conversationSelect });
  const [raw, candidates, marks] = await Promise.all([entries(ctx, conversations), candidatesFor(ctx, conversations), marksFor(ctx.organizationId, conversations.map((c) => c.id))]);
  return raw.map(({ conversationId, refKey, ...entry }) => {
    const cand = candidates.get(conversationId)!;
    const marked = marks.get(`${conversationId}|${refKey}`) ?? [];
    const effective = marked.length ? marked : cand.all.length === 1 ? cand.all : [];
    const seen = new Set(cand.options.map((o) => o.id));
    return {
      entry: { ...entry, mark: { conversationId, refKey, options: cand.options, caseIds: effective.filter((id) => seen.has(id)) } } satisfies WhatsappEntry,
      cases: effective,
      // falta marcar: há mais de um processo possível e ninguém escolheu
      pending: !marked.length && cand.all.length > 1,
    };
  });
}

/** Entradas que pertencem a este processo. Quem chama já conferiu o acesso ao processo. */
export async function whatsappForCase(ctx: TenantContext, caseId: string): Promise<WhatsappEntry[]> {
  const rows = await load(ctx, {
    OR: [{ caseId }, { caseLinks: { some: { caseId } } }, { client: { is: { parties: { some: { caseId } } } } }, { historyMarks: { some: { caseId } } }],
  });
  return rows.filter((r) => r.cases.includes(caseId)).map((r) => r.entry);
}

/** Tudo do cliente, marcado ou não, e quantas entradas ainda pedem a marcação. */
export async function whatsappForClient(ctx: TenantContext, clientId: string) {
  const rows = await load(ctx, { clientId });
  return { entries: rows.map((r) => r.entry), pending: rows.filter((r) => r.pending).length };
}

const markSchema = z.object({ conversationId: z.uuid(), refKey: z.string().regex(REF_KEY), caseIds: z.array(z.uuid()).max(20) });

/** Grava de quais processos é um dia de conversa ou uma ligação. Lista vazia desfaz. */
export async function markWhatsappCases(ctx: TenantContext, raw: unknown): Promise<void> {
  assertCan(ctx, "whatsapp:write");
  assertCan(ctx, "cases:read");
  const input = markSchema.parse(raw);
  const org = ctx.organizationId;
  const conversation = await db.whatsappConversation.findFirst({ where: { AND: [{ id: input.conversationId, organizationId: org }, conversationVisibility(ctx)] }, select: conversationSelect });
  if (!conversation) throw new NotFoundError("Conversa não encontrada.");
  const options = (await candidatesFor(ctx, [conversation])).get(conversation.id)!.options.map((o) => o.id);
  const chosen = [...new Set(input.caseIds)];
  if (chosen.some((id) => !options.includes(id))) throw new ValidationError("Processo não encontrado para esta conversa.");
  await db.$transaction(async (tx) => {
    // só troca o que a pessoa vê: marca em processo sigiloso de outra equipe continua como está
    await tx.whatsappHistoryMark.deleteMany({ where: { organizationId: org, conversationId: conversation.id, refKey: input.refKey, caseId: { in: options } } });
    if (chosen.length) await tx.whatsappHistoryMark.createMany({ data: chosen.map((caseId) => ({ organizationId: org, conversationId: conversation.id, refKey: input.refKey, caseId, markedById: ctx.userId })), skipDuplicates: true });
    await audit({ action: "whatsapp.history_mark", organizationId: org, userId: ctx.userId, resourceType: "whatsapp_conversation", resourceId: conversation.id, metadata: { refKey: input.refKey, caseIds: chosen }, meta: ctx.meta }, tx);
  });
}
