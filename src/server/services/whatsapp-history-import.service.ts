import { db } from "@/lib/db/client";
import { logger } from "@/lib/logging/logger";
import { NotFoundError } from "@/lib/permissions/check";
import { FORMAT_LABEL, parseImportCsv, type ImportContact, type ImportFormat, type ImportMessage, type ImportNote } from "@/lib/whatsapp/chat-import";
import { fold, type HistoryCsvError } from "@/lib/whatsapp/history-csv";
import { onlyDigits, phoneCandidates } from "@/lib/whatsapp/phone";
import { assertCan, type TenantContext } from "@/server/context";
import { audit } from "./audit.service";
import { isUniqueViolation } from "./db-errors";
import { ensureHistoricalConversation, ingestHistoricalMessage, SAME_MESSAGE_MS } from "./whatsapp-ingest.service";

export type HistoryImportReport = {
  dryRun: boolean;
  format: ImportFormat;
  formatLabel: string;
  /** Linhas de dados no arquivo (sem o cabeçalho). */
  total: number;
  /** Quando o relatório não é importado (Diálogos, Acessos), o porquê. */
  notImported: string | null;
  /** Mensagens novas (na simulação: que seriam gravadas) e as que já estavam no Chat. */
  messages: { new: number; existing: number };
  notes: { new: number; existing: number };
  /** Contatos distintos no arquivo e quantas conversas novas eles criam. */
  contacts: number;
  newConversations: number;
  /** Etiquetas que serão criadas e quantas marcações de etiqueta em conversas são novas. */
  newLabels: string[];
  labelLinks: number;
  /** Autores do arquivo sem usuário correspondente no LegalOS (o nome fica no texto). */
  unmatchedAuthors: string[];
  /** Descartadas por serem de um número do escritório que não está cadastrado no LegalOS. */
  unknownNumber: number;
  unknownNumbers: string[];
  skipped: Record<string, number>;
  errors: HistoryCsvError[];
  errorCount: number;
};

const MAX_ERRORS_SHOWN = 50;
const LABEL_COLORS = ["#2563eb", "#16a34a", "#d97706", "#dc2626", "#7c3aed", "#0891b2", "#db2777", "#4b5563"];

/** Identificador da mensagem importada: por número, para que o mesmo arquivo em outro número não colida. */
const csvMessageId = (accountId: string, key: string) => `csv:${accountId}:${key}`;

type Account = { id: string; organizationId: string };

/** Autor do relatório → usuário do escritório: nome igual, ou nome que começa com ele (sem "Dr./Dra."), se for único. */
export function authorMatcher(users: { id: string; name: string }[]) {
  const strip = (s: string) => fold(s.replace(/^\s*dr[a]?\.?\s+/i, ""));
  const names = users.map((u) => ({ id: u.id, full: strip(u.name) }));
  const cache = new Map<string, string | null>();
  return (author: string | null): string | null => {
    if (!author) return null;
    if (cache.has(author)) return cache.get(author)!;
    const a = strip(author);
    let id: string | null = null;
    if (a) {
      const exact = names.filter((n) => n.full === a);
      const prefix = exact.length ? exact : names.filter((n) => n.full.startsWith(a));
      id = prefix.length === 1 ? prefix[0]!.id : null;
    }
    cache.set(author, id);
    return id;
  };
}

/**
 * Importa conversas de uma planilha (modelo do LegalOS ou relatórios do ChatGuru), como a importação automática do QR-Code:
 * mensagens e anotações entram como históricas, conversas novas ficam em Encerradas e nada é enviado ao cliente.
 * Linhas com número do escritório (coluna própria ou "Aparelho" do ChatGuru) vão para o número cadastrado correspondente;
 * as de números que não estão no LegalOS são descartadas. Sem essa informação, tudo vai para `accountId`.
 */
export async function importHistoryCsv(ctx: TenantContext, input: { accountId: string; csv: string; dryRun: boolean }): Promise<HistoryImportReport> {
  assertCan(ctx, "whatsapp:manage");
  const accounts = await db.whatsappAccount.findMany({ where: { organizationId: ctx.organizationId }, select: { id: true, organizationId: true, provider: true, qrPhone: true, displayPhone: true } });
  const fallback = accounts.find((a) => a.id === input.accountId);
  if (!fallback) throw new NotFoundError("Número do WhatsApp não encontrado.");

  const byPhone = new Map<string, Account>();
  for (const a of accounts) {
    const phone = onlyDigits((a.provider === "QR" ? a.qrPhone : a.displayPhone) ?? "");
    if (phone) for (const c of phoneCandidates(phone.length <= 11 ? `55${phone}` : phone)) byPhone.set(c, a);
  }
  const accountFor = (office: string) => phoneCandidates(office).map((c) => byPhone.get(c)).find(Boolean) ?? null;

  const parsed = parseImportCsv(input.csv, ctx.timezone);
  const report: HistoryImportReport = {
    dryRun: input.dryRun, format: parsed.format, formatLabel: FORMAT_LABEL[parsed.format], total: parsed.total, notImported: parsed.notImported,
    messages: { new: 0, existing: 0 }, notes: { new: 0, existing: 0 }, contacts: 0, newConversations: 0, newLabels: [], labelLinks: 0,
    unmatchedAuthors: [], unknownNumber: 0, unknownNumbers: [], skipped: parsed.skipped,
    errors: parsed.errors.slice(0, MAX_ERRORS_SHOWN), errorCount: parsed.errors.length,
  };
  if (parsed.notImported) return report;

  // Roteia cada item para o número do escritório.
  const unknown = new Set<string>();
  const msgs: { item: ImportMessage | ImportNote; account: Account; id: string }[] = [];
  const contacts: { item: ImportContact; account: Account }[] = [];
  for (const item of parsed.items) {
    const office = item.kind === "note" ? null : item.office;
    const account = office ? accountFor(office) : fallback;
    if (!account) { report.unknownNumber++; unknown.add(office!); continue; }
    if (item.kind === "contact") contacts.push({ item, account });
    else msgs.push({ item, account, id: csvMessageId(account.id, item.key) });
  }
  report.unknownNumbers = [...unknown].slice(0, 10);

  // Autores → usuários do escritório.
  const members = await db.membership.findMany({ where: { organizationId: ctx.organizationId }, select: { user: { select: { id: true, name: true } } } });
  const authorOf = authorMatcher(members.map((m) => m.user));
  const unmatched = new Set<string>();
  for (const { item } of msgs) if (item.author && !authorOf(item.author)) unmatched.add(item.author);
  report.unmatchedAuthors = [...unmatched].sort();

  // O que já existe.
  const existing = new Set<string>();
  for (let i = 0; i < msgs.length; i += 1000) {
    const found = await db.whatsappMessage.findMany({ where: { waMessageId: { in: msgs.slice(i, i + 1000).map((m) => m.id) } }, select: { waMessageId: true } });
    for (const f of found) if (f.waMessageId) existing.add(f.waMessageId);
  }
  const pairs = new Map<string, { accountId: string; waId: string }>();
  for (const { item, account } of [...msgs, ...contacts]) pairs.set(`${account.id}|${item.waId}`, { accountId: account.id, waId: item.waId });
  const known = new Map<string, string>(); // par → id da conversa
  for (const accountId of new Set([...pairs.values()].map((p) => p.accountId))) {
    const waIds = [...pairs.values()].filter((p) => p.accountId === accountId).map((p) => p.waId);
    for (let i = 0; i < waIds.length; i += 1000) {
      const convs = await db.whatsappConversation.findMany({ where: { accountId, waId: { in: waIds.slice(i, i + 1000) } }, select: { id: true, waId: true } });
      for (const c of convs) known.set(`${accountId}|${c.waId}`, c.id);
    }
  }
  // A mesma mensagem que já veio do celular (outro identificador) não entra de novo. Cada uma casa uma vez só.
  const taken = new Set<string>();
  const byConversation = new Map<string, { item: ImportMessage; id: string }[]>();
  for (const { item, account, id } of msgs) {
    const convId = known.get(`${account.id}|${item.waId}`);
    if (!convId || item.kind === "note" || existing.has(id)) continue;
    byConversation.set(convId, [...(byConversation.get(convId) ?? []), { item, id }]);
  }
  for (const [conversationId, list] of byConversation) {
    const times = list.map((x) => x.item.timestamp.getTime());
    const rows = await db.whatsappMessage.findMany({
      where: { conversationId, organizationId: ctx.organizationId, direction: { in: ["IN", "OUT"] }, waMessageId: { startsWith: "qr:" }, createdAt: { gte: new Date(Math.min(...times) - SAME_MESSAGE_MS), lte: new Date(Math.max(...times) + SAME_MESSAGE_MS) } },
      select: { id: true, direction: true, body: true, createdAt: true },
    });
    for (const { item, id } of list) {
      const distance = (r: { createdAt: Date }) => Math.abs(r.createdAt.getTime() - item.timestamp.getTime());
      const match = rows.filter((r) => !taken.has(r.id) && r.direction === (item.fromMe ? "OUT" : "IN") && r.body === item.text && distance(r) <= SAME_MESSAGE_MS).sort((a, b) => distance(a) - distance(b))[0];
      if (match) { taken.add(match.id); existing.add(id); }
    }
  }
  report.contacts = new Set([...pairs.values()].map((p) => p.waId)).size;
  report.newConversations = [...pairs.keys()].filter((k) => !known.has(k)).length;

  // Etiquetas (relatório de Chats do ChatGuru).
  const tagNames = [...new Set(contacts.flatMap((c) => c.item.tags))];
  const labels = new Map<string, string>(); // nome em minúsculas → id
  if (tagNames.length) {
    const rows = await db.whatsappLabel.findMany({ where: { organizationId: ctx.organizationId }, select: { id: true, name: true } });
    for (const l of rows) labels.set(l.name.toLowerCase(), l.id);
  }
  report.newLabels = tagNames.filter((t) => !labels.has(t.toLowerCase()));
  const linked = new Set<string>();
  const convIds = [...known.values()];
  if (tagNames.length && convIds.length) {
    const rows = await db.whatsappConversationLabel.findMany({ where: { organizationId: ctx.organizationId, conversationId: { in: convIds } }, select: { conversationId: true, labelId: true } });
    for (const r of rows) linked.add(`${r.conversationId}|${r.labelId}`);
  }
  const linkCount = (convId: string | undefined, tags: string[]) => tags.filter((t) => { const l = labels.get(t.toLowerCase()); return !convId || !l || !linked.has(`${convId}|${l}`); }).length;

  if (input.dryRun) {
    for (const { item, id } of msgs) report[item.kind === "note" ? "notes" : "messages"][existing.has(id) ? "existing" : "new"]++;
    for (const { item, account } of contacts) report.labelLinks += linkCount(known.get(`${account.id}|${item.waId}`), item.tags);
    return report;
  }

  // Contatos primeiro (com a data de cadastro do ChatGuru), depois mensagens em ordem cronológica.
  for (const [i, name] of report.newLabels.entries()) {
    const l = await db.whatsappLabel
      .create({ data: { organizationId: ctx.organizationId, name, color: LABEL_COLORS[i % LABEL_COLORS.length]!, createdById: ctx.userId }, select: { id: true } })
      .catch(async (e) => {
        if (!isUniqueViolation(e)) throw e; // criada por outra pessoa no meio da importação
        return db.whatsappLabel.findFirstOrThrow({ where: { organizationId: ctx.organizationId, name: { equals: name, mode: "insensitive" } }, select: { id: true } });
      });
    labels.set(name.toLowerCase(), l.id);
  }
  for (const { item, account } of contacts) {
    const conv = await ensureHistoricalConversation(account, { waId: item.waId, contactName: item.name, createdAt: item.createdAt });
    const labelIds = item.tags.map((t) => labels.get(t.toLowerCase())).filter((x): x is string => !!x);
    if (labelIds.length) {
      const r = await db.whatsappConversationLabel.createMany({ data: labelIds.map((labelId) => ({ conversationId: conv.id, labelId, organizationId: ctx.organizationId })), skipDuplicates: true });
      report.labelLinks += r.count;
    }
  }
  msgs.sort((a, b) => a.item.timestamp.getTime() - b.item.timestamp.getTime());
  for (const { item, account, id } of msgs) {
    const bucket = report[item.kind === "note" ? "notes" : "messages"];
    if (existing.has(id)) { bucket.existing++; continue; }
    const authorId = authorOf(item.author);
    const created = await (item.kind === "note"
      ? ingestHistoricalMessage(account, { waMessageId: id, waId: item.waId, contactName: item.name, type: "text", text: authorId || !item.author ? item.text : `${item.author}: ${item.text}`, timestamp: item.timestamp, fromMe: false }, { note: true, authorId })
      : ingestHistoricalMessage(account, { waMessageId: id, waId: item.waId, contactName: item.name, type: item.type, text: item.text, timestamp: item.timestamp, fromMe: item.fromMe }, { authorId, automatic: item.automatic })
    ).catch((e: unknown) => {
      // Uma linha problemática não interrompe as demais.
      logger.warn("whatsapp.history_csv_row_failed", { line: item.line, error: e instanceof Error ? e.message.slice(0, 200) : String(e) });
      report.errorCount++;
      if (report.errors.length < MAX_ERRORS_SHOWN) report.errors.push({ line: item.line, message: "Não foi possível gravar esta linha." });
      return null;
    });
    if (created !== null) bucket[created ? "new" : "existing"]++;
  }
  // Nomes informados preenchem conversas que ainda não tinham nome (nunca sobrescrevem).
  const names = new Map<string, string>();
  for (const { item, account } of msgs) if (item.name && !names.has(`${account.id}|${item.waId}`)) names.set(`${account.id}|${item.waId}`, item.name);
  for (const [k, contactName] of names) {
    const [accountId, waId] = k.split("|") as [string, string];
    await db.whatsappConversation.updateMany({ where: { accountId, waId, contactName: null }, data: { contactName } });
  }

  await audit({
    action: "whatsapp.history_csv_import", organizationId: ctx.organizationId, userId: ctx.userId, resourceType: "whatsapp_account", resourceId: fallback.id,
    metadata: { format: parsed.format, total: report.total, messages: report.messages, notes: report.notes, newConversations: report.newConversations, newLabels: report.newLabels.length, labelLinks: report.labelLinks, unknownNumber: report.unknownNumber, errors: report.errorCount },
    meta: ctx.meta,
  });
  return report;
}
