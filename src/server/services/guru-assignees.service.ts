import { db } from "@/lib/db/client";
import { ValidationError } from "@/lib/permissions/check";
import { parseImportCsv, type ImportMessage } from "@/lib/whatsapp/chat-import";
import { phoneCandidates } from "@/lib/whatsapp/phone";
import { assertCan, type TenantContext } from "@/server/context";
import { audit } from "./audit.service";
import { conversationVisibility, usersWithConversationAccess } from "./chat-visibility";
import { listActiveMembers } from "./members";
import { authorMatcher } from "./whatsapp-history-import.service";

/**
 * Define o responsável das conversas pelo relatório "Mensagens" do ChatGuru: quem da equipe mais respondeu
 * nos últimos 30 dias de atendimento daquele contato. Só preenche conversa SEM responsável; nada é enviado.
 */
const WINDOW_MS = 30 * 86_400_000;

export async function guruAssignees(ctx: TenantContext, input: { csv: string; map: Record<string, string>; apply: boolean }) {
  assertCan(ctx, "whatsapp:manage");
  assertCan(ctx, "whatsapp:write");
  const org = ctx.organizationId;
  const parsed = parseImportCsv(input.csv, ctx.timezone);
  if (parsed.format !== "chatguru_mensagens") throw new ValidationError("Envie o relatório \"Mensagens\" do ChatGuru.");
  if (!parsed.items.length) throw new ValidationError(parsed.errors[0]?.message ?? "Nenhuma mensagem encontrada no arquivo.");

  const members = await listActiveMembers(ctx);
  const names = new Map(members.map((m) => [m.id, m.name]));
  const guess = authorMatcher(members);

  const chats = new Map<string, { name: string | null; team: { at: number; author: string }[] }>();
  for (const m of parsed.items as ImportMessage[]) {
    const chat = chats.get(m.waId) ?? { name: m.name, team: [] };
    if (m.author) chat.team.push({ at: m.timestamp.getTime(), author: m.author });
    chats.set(m.waId, chat);
  }
  // Nome no ChatGuru → pessoa do LegalOS: a escolha de quem importa vale sobre o palpite ("" = ignorar).
  const messages = new Map<string, number>();
  for (const c of chats.values()) for (const t of c.team) messages.set(t.author, (messages.get(t.author) ?? 0) + 1);
  const personOf = new Map<string, string>();
  const authors = [...messages].sort((a, b) => b[1] - a[1]).map(([author, count]) => {
    const chosen = Object.hasOwn(input.map, author) ? input.map[author]! : (guess(author) ?? "");
    const userId = names.has(chosen) ? chosen : "";
    if (userId) personOf.set(author, userId);
    return { author, count, userId };
  });

  const waIds = [...new Set([...chats.keys()].flatMap(phoneCandidates))];
  const conversations = await db.whatsappConversation.findMany({
    where: { AND: [{ organizationId: org, waId: { in: waIds } }, conversationVisibility(ctx)] },
    select: { id: true, waId: true, assignedToId: true, contactName: true, client: { select: { name: true } } },
  });
  const byWaId = new Map<string, typeof conversations>();
  for (const c of conversations) byWaId.set(c.waId, [...(byWaId.get(c.waId) ?? []), c]);

  const skipped = { notInLegalos: 0, alreadyAssigned: 0, noTeamReply: 0, noPerson: 0, noAccess: 0 };
  const rows: { conversationId: string; name: string; phone: string; userId: string; person: string; split: boolean }[] = [];
  const access = new Map<string, boolean>(); // quem pode receber conversa de WhatsApp
  const readers = new Set(
    (await db.membership.findMany({ where: { organizationId: org, status: "ACTIVE", role: { permissions: { has: "whatsapp:read" } } }, select: { userId: true } })).map((m) => m.userId),
  );
  const seen = new Set<string>();
  for (const [waId, chat] of chats) {
    const found = [...new Set(phoneCandidates(waId).flatMap((w) => byWaId.get(w) ?? []))].filter((c) => !seen.has(c.id));
    if (!found.length) { skipped.notInLegalos++; continue; }
    if (!chat.team.length) { skipped.noTeamReply += found.length; continue; }
    const last = Math.max(...chat.team.map((t) => t.at));
    const recent = chat.team.filter((t) => t.at >= last - WINDOW_MS);
    const score = new Map<string, number>();
    for (const t of recent) {
      const id = personOf.get(t.author);
      if (id) score.set(id, (score.get(id) ?? 0) + 1);
    }
    const top = [...score].sort((a, b) => b[1] - a[1])[0];
    for (const c of found) {
      seen.add(c.id);
      if (c.assignedToId) { skipped.alreadyAssigned++; continue; }
      if (!top) { skipped.noPerson++; continue; }
      const [userId, count] = top;
      const key = `${c.id}|${userId}`;
      if (!access.has(key)) access.set(key, readers.has(userId) && (await usersWithConversationAccess(org, c.id, [userId])).length > 0);
      if (!access.get(key)) { skipped.noAccess++; continue; }
      rows.push({ conversationId: c.id, name: c.client?.name ?? c.contactName ?? chat.name ?? c.waId, phone: c.waId, userId, person: names.get(userId)!, split: count / recent.length < 0.6 });
    }
  }
  rows.sort((a, b) => a.person.localeCompare(b.person) || a.name.localeCompare(b.name));

  let applied = 0;
  if (input.apply) {
    for (const userId of new Set(rows.map((r) => r.userId))) {
      const ids = rows.filter((r) => r.userId === userId).map((r) => r.conversationId);
      // "assignedToId: null" também na gravação: quem foi definido no meio do caminho não é trocado.
      const changed = await db.whatsappConversation.updateManyAndReturn({ where: { organizationId: org, id: { in: ids }, assignedToId: null }, data: { assignedToId: userId, assignedAt: new Date() }, select: { id: true } });
      applied += changed.length;
      await db.dailyManagerItem.updateMany({ where: { organizationId: org, conversationId: { in: changed.map((c) => c.id) } }, data: { assigneeId: userId } });
    }
    await audit({ action: "whatsapp.assign_import", organizationId: org, userId: ctx.userId, resourceType: "whatsapp_conversation", resourceId: org, metadata: { applied }, meta: ctx.meta });
  }
  return { authors, members: members.map((m) => ({ id: m.id, name: m.name })), rows, skipped, applied };
}
