import { randomInt } from "node:crypto";
import { db } from "@/lib/db/client";
import { dateToYmd } from "@/lib/dates/ymd";
import { calculateDeadline } from "@/lib/deadlines/calculator";
import { logger } from "@/lib/logging/logger";
import { deadlineSuggestion } from "@/lib/notices/triage-rules";
import { ValidationError } from "@/lib/permissions/check";
import { normalizeWaId, phoneCandidates } from "@/lib/whatsapp/phone";
import { can, type TenantContext } from "@/server/context";
import { audit } from "./audit.service";
import { createDeadline, validateDeadline } from "./deadline.service";
import { notify } from "./notification.service";
import { noticeClock } from "./notice-clock.service";
import { resolveTenantContext } from "./tenant.service";
import { getTransport } from "./whatsapp-transport";

/**
 * Tratar a publicação pelo WhatsApp: quem ligou a opção recebe, no próprio celular, a publicação nova dos seus processos
 * com a sugestão de prazo. Responde "OK <código>" e o prazo é criado (e validado, se a pessoa pode validar); "NÃO
 * <código>" deixa para tratar na Central. Só a própria pessoa responde (o número precisa ser o cadastrado por ela).
 * Nada vai para cliente: a mensagem sai do número do escritório para o advogado.
 */

const ASK_TTL_MS = 72 * 3600_000;
const CODE_CHARS = "ACDEFHJKMNPRTUVWXY34679";
const appUrl = () => (process.env.APP_URL ?? "http://localhost:3000").replace(/\/$/, "");
const br = (ymd: string | null) => (ymd ? `${ymd.slice(8, 10)}/${ymd.slice(5, 7)}/${ymd.slice(0, 4)}` : "—");

function newCode() {
  return Array.from({ length: 3 }, () => CODE_CHARS[randomInt(CODE_CHARS.length)]).join("");
}

// ---------------------------------------------------------------- preferências
export async function getWhatsappNoticePrefs(ctx: TenantContext) {
  const p = await db.pushPreference.findUnique({ where: { organizationId_userId: { organizationId: ctx.organizationId, userId: ctx.userId } }, select: { whatsappPhone: true, whatsappNotices: true } });
  const acc = await db.whatsappAccount.findFirst({ where: { organizationId: ctx.organizationId, isPrimary: true }, select: { enabled: true, provider: true } });
  return { phone: p?.whatsappPhone ?? "", enabled: p?.whatsappNotices ?? false, officeConnected: Boolean(acc?.enabled), provider: acc?.provider ?? null };
}

export async function saveWhatsappNoticePrefs(ctx: TenantContext, input: { phone: string; enabled: boolean }) {
  const phone = input.phone.trim();
  const waId = phone ? normalizeWaId(phone) : null;
  if (phone && !waId) throw new ValidationError("Celular inválido. Use DDD + número, ex.: (11) 98765-4321.", { phone: ["Celular inválido."] });
  if (input.enabled && !waId) throw new ValidationError("Informe o celular para receber pelo WhatsApp.", { phone: ["Informe o celular."] });
  const data = { whatsappPhone: waId, whatsappNotices: input.enabled && Boolean(waId) };
  await db.pushPreference.upsert({ where: { organizationId_userId: { organizationId: ctx.organizationId, userId: ctx.userId } }, create: { organizationId: ctx.organizationId, userId: ctx.userId, ...data }, update: data });
  await audit({ action: "notice_whatsapp.prefs", organizationId: ctx.organizationId, userId: ctx.userId, resourceType: "user", resourceId: ctx.userId, metadata: { enabled: data.whatsappNotices }, meta: ctx.meta });
  return data;
}

export async function sendWhatsappNoticeTest(ctx: TenantContext) {
  const p = await getWhatsappNoticePrefs(ctx);
  if (!p.phone) throw new ValidationError("Salve o celular antes de testar.");
  const t = await getTransport(ctx.organizationId, undefined, { offChat: true });
  await t.sendText(p.phone, "LegalOS: teste do aviso de publicações pelo WhatsApp. Quando chegar uma publicação num processo seu, ela vem aqui com a sugestão de prazo; responda OK e o código para criar o prazo.");
}

// ---------------------------------------------------------------- envio
export function askText(a: { kindLabel: string; caseNumber: string; caseTitle: string | null; court: string | null; noticeTitle: string; excerpt: string; code: string; days: number | null; countType: string | null; actLabel: string | null; startDate: string | null; dueDate: string | null; link: string; conflict: boolean; noDate?: boolean }) {
  const lines = [
    `*LegalOS · ${a.kindLabel} nova*`,
    `Processo ${a.caseNumber}${a.caseTitle ? ` (${a.caseTitle})` : ""}${a.court ? ` · ${a.court}` : ""}`,
    a.noticeTitle,
    "",
    a.excerpt,
    "",
  ];
  if (a.days && a.dueDate) {
    lines.push(`*Sugestão:* ${a.actLabel ?? "prazo"} — ${a.days} dias ${a.countType === "CALENDAR" ? "corridos" : "úteis"}, intimação em ${br(a.startDate)}, *vence ${br(a.dueDate)}*.`);
    if (a.conflict) lines.push("Atenção: o mesmo ato chegou pelo Diário e pelo tribunal com datas diferentes; usei a mais cedo.");
    lines.push("", `Responda *OK ${a.code}* para criar o prazo, ou *NÃO ${a.code}* para tratar depois na Central.`);
  } else if (a.noDate) {
    lines.push("Sem data confirmada de publicação ou intimação: não vou sugerir o vencimento. Abra para conferir a data e criar o prazo.");
  } else {
    lines.push("Não identifiquei o prazo no texto: abra para tratar.");
  }
  lines.push(a.link);
  return lines.join("\n");
}

/** Chamado pela rotina de avisos para cada (publicação nova × responsável). Idempotente por publicação e pessoa. */
export async function sendNoticeAsk(organizationId: string, noticeId: string, userId: string, now = new Date()): Promise<"SENT" | "SKIPPED" | "FAILED"> {
  const pref = await db.pushPreference.findUnique({ where: { organizationId_userId: { organizationId, userId } }, select: { whatsappPhone: true, whatsappNotices: true } });
  if (!pref?.whatsappNotices || !pref.whatsappPhone) return "SKIPPED";
  if (await db.noticeWhatsappAsk.findUnique({ where: { noticeId_userId: { noticeId, userId } }, select: { id: true } })) return "SKIPPED";
  const ctx = await resolveTenantContext(userId, organizationId);
  if (!ctx) return "SKIPPED";
  const n = await db.courtNotice.findFirst({ where: { id: noticeId, organizationId }, select: { id: true, title: true, content: true, courtCode: true, court: true, caseNumber: true, sourceSystem: true, publishedAt: true, case: { select: { title: true, number: true } } } });
  if (!n) return "SKIPPED";
  const sug = deadlineSuggestion(`${n.title}\n${n.content}`, { court: [n.courtCode, n.court].filter(Boolean).join(" ") });
  const clock = await noticeClock(ctx, noticeId, now);
  // Só há sugestão com data real de publicação/intimação: contar a partir de hoje daria um vencimento mais tarde que o verdadeiro.
  const startDate = n.publishedAt && clock ? clock.safeIntimation : null;
  let dueDate: string | null = null;
  if (startDate && sug.days && sug.countType) {
    try { dueDate = calculateDeadline({ startDate, days: sug.days, countType: sug.countType, forensic: true, court: n.courtCode ?? null }).dueDate; } catch { dueDate = null; }
  }
  const canDraft = can(ctx, "deadlines:write") && Boolean(sug.days && dueDate);
  const code = newCode();
  const kindLabel = n.sourceSystem === "pje" || n.sourceSystem === "eproc" ? "Intimação" : "Publicação";
  const excerpt = n.content.replace(/\s+/g, " ").trim().slice(0, 380) + (n.content.length > 380 ? "…" : "");
  const text = askText({ kindLabel, caseNumber: n.case?.number ?? n.caseNumber ?? "—", caseTitle: n.case?.title ?? null, court: n.courtCode ?? n.court, noticeTitle: n.title, excerpt, code, days: canDraft ? sug.days : null, countType: sug.countType, actLabel: sug.actLabel ?? sug.kind, startDate, dueDate, link: `${appUrl()}/escritorio/juridico/publicacoes/${n.id}`, conflict: Boolean(clock?.conflict), noDate: !startDate });
  const ask = await db.noticeWhatsappAsk.create({ data: { organizationId, noticeId, userId, waId: pref.whatsappPhone, code, title: `${sug.kind} — ${n.case?.title ?? n.caseNumber ?? n.title}`.slice(0, 200), kind: sug.kind, startDate: canDraft && startDate ? new Date(`${startDate}T00:00:00Z`) : null, days: canDraft ? sug.days : null, countType: canDraft ? sug.countType : null, dueDate: dueDate && canDraft ? new Date(`${dueDate}T00:00:00Z`) : null, status: canDraft ? "SENT" : "INFO" } }).catch(() => null);
  if (!ask) return "SKIPPED"; // outra rodada já enviou
  try {
    const t = await getTransport(organizationId, undefined, { offChat: true });
    const id = await t.sendText(pref.whatsappPhone, text);
    await db.noticeWhatsappAsk.update({ where: { id: ask.id }, data: { waMessageId: id } });
    return "SENT";
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    await db.noticeWhatsappAsk.update({ where: { id: ask.id }, data: { status: "FAILED", error: msg.slice(0, 300) } });
    logger.warn("notice_whatsapp.send_failed", { organizationId, error: msg });
    return "FAILED";
  }
}

// ---------------------------------------------------------------- resposta
/**
 * Prazo (não cancelado) já criado para o mesmo ato: pela própria publicação ou pela mesma comunicação vinda pela outra via
 * (DJEN × PJe/eproc). Na outra via, só conta se o tipo e a quantidade de dias forem iguais — outro ato da mesma semana não é o mesmo prazo.
 */
async function existingDeadline(ctx: TenantContext, caseId: string, ask: { noticeId: string; kind: string | null; days: number | null }, now: Date) {
  const twin = (await noticeClock(ctx, ask.noticeId, now))?.twin?.id;
  return db.deadline.findFirst({
    where: { organizationId: ctx.organizationId, caseId, status: { not: "CANCELED" }, OR: [{ sourceNoticeId: ask.noticeId }, ...(twin ? [{ sourceNoticeId: twin, days: ask.days, kind: ask.kind }] : [])] },
    select: { id: true, title: true, dueDate: true },
  });
}

const REPLY = /^\s*(ok|sim|aprovo|aprovado|confirmo|n[aã]o|nao|n)\b[\s.,:-]*([a-z0-9]{3})?\s*[.!]*\s*$/i;

/** É o eco (QR-Code) de uma mensagem que esta rotina enviou? Não vira conversa no Chat. */
export async function isNoticeAskEcho(waMessageId: string): Promise<boolean> {
  return Boolean(await db.noticeWhatsappAsk.findFirst({ where: { OR: [{ waMessageId }, { replyMessageIds: { has: waMessageId } }] }, select: { id: true } }));
}

/**
 * Resposta do advogado. Devolve true quando a mensagem era resposta a uma publicação (aí ela não entra no Chat).
 * Só aceita do mesmo número que a pessoa cadastrou, para pedidos das últimas 72 h.
 */
export async function handleNoticeReply(organizationId: string, accountId: string, waId: string, text: string | null | undefined, now = new Date(), sentAt?: Date, quiet = false): Promise<boolean> {
  const m = REPLY.exec(text ?? "");
  if (!m) return false;
  const cands = phoneCandidates(waId);
  const pending = await db.noticeWhatsappAsk.findMany({ where: { organizationId, waId: { in: cands }, status: "SENT", createdAt: { gte: new Date(now.getTime() - ASK_TTL_MS), ...(sentAt ? { lte: new Date(sentAt.getTime() + 60_000) } : {}) } }, orderBy: { createdAt: "desc" } });
  if (!pending.length) return false;
  const yes = !/^n/i.test(m[1]!);
  const code = m[2]?.toUpperCase();
  const target = code ? pending.find((p) => p.code === code) : pending.length === 1 ? pending[0] : null;
  /** Aviso dentro do sistema: é o rastro quando nada pode (ou conseguiu) sair pelo WhatsApp, e em toda falha. */
  const warn = async (body: string) => {
    const asks = target ? [target] : [...new Map(pending.map((p) => [p.userId, p])).values()];
    await notify(asks.map((a) => ({ organizationId, userId: a.userId, kind: "notice.whatsapp_reply", title: "Resposta a publicação pelo WhatsApp", body, link: `/escritorio/juridico/publicacoes/${a.noticeId}`, dedupeKey: `notice.whatsapp_reply:${a.id}:${(sentAt ?? now).getTime()}` })))
      .catch((e) => logger.error("notice_whatsapp.notify_failed", { organizationId, error: e instanceof Error ? e.message : String(e) }));
  };
  const reply = async (body: string, failed = false) => {
    let sent = false;
    if (!quiet) {
      // resposta recebida com atraso não dispara envio sozinho: só o aviso interno
      try {
        const t = await getTransport(organizationId, accountId, { offChat: true });
        const id = await t.sendText(waId, body);
        sent = true;
        await db.noticeWhatsappAsk.update({ where: { id: (target ?? pending[0]!).id }, data: { replyMessageIds: { push: id } } });
      } catch (e) {
        logger.warn("notice_whatsapp.reply_failed", { organizationId, error: e instanceof Error ? e.message : String(e) });
      }
    }
    if (failed || !sent) await warn(quiet ? `Sua resposta "${(text ?? "").trim().slice(0, 40)}" chegou com atraso e nada foi enviado de volta. ${body}` : body);
  };
  if (!target && code) return false; // código que não é de publicação (pode ser do assistente)
  if (!target) {
    await reply(code ? `Não achei a publicação ${code} pendente. Confira o código na mensagem.` : `Você tem ${pending.length} publicações esperando resposta, e nenhum prazo foi criado. Responda OK ou NÃO seguido do código (ex.: OK ${pending[0]!.code}).`);
    return true;
  }
  const claimed = await db.noticeWhatsappAsk.updateMany({ where: { id: target.id, status: "SENT" }, data: { status: yes ? "APPROVING" : "REJECTED", answeredAt: now } });
  if (claimed.count !== 1) return true;
  if (!yes) {
    await reply(`Certo: não criei o prazo (${target.code}). A publicação continua na Central Judicial para tratar.`);
    return true;
  }
  try {
    const ctx = await resolveTenantContext(target.userId, organizationId, { userAgent: "whatsapp" });
    const n = await db.courtNotice.findFirst({ where: { id: target.noticeId, organizationId }, select: { caseId: true, publishedAt: true, sourceSystem: true } });
    const dated = Boolean(n?.publishedAt) && ["pje", "eproc", "djen"].includes(n?.sourceSystem ?? "");
    if (!ctx || !n?.caseId || !dated || !target.startDate || !target.dueDate || !target.days) {
      await db.noticeWhatsappAsk.update({ where: { id: target.id }, data: { status: "FAILED", error: "Sem processo, sem prazo sugerido ou sem acesso." } });
      await reply("Não consegui criar o prazo por aqui. Abra a publicação na Central Judicial para tratar.", true);
      return true;
    }
    const start = target.startDate ? dateToYmd(target.startDate) : "";
    const caseId = n.caseId;
    const dueDate = target.dueDate;
    // A trava por processo impede que dois responsáveis respondendo ao mesmo tempo criem o prazo duas vezes.
    const { existing, created } = await db.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`wa-deadline:${caseId}`},0))`;
      const existing = await existingDeadline(ctx, caseId, target, now);
      if (existing) return { existing, created: null };
      const created = await createDeadline(ctx, { caseId, title: target.title, kind: target.kind ?? "", startDate: start, days: String(target.days), countType: (target.countType ?? "BUSINESS") as "BUSINESS", dueDate: dateToYmd(dueDate), internalDueDate: "", responsibleId: ctx.userId, notes: "Criado pela resposta OK no WhatsApp.", calculationNote: `Intimação em ${br(start)}; ${target.days} dias ${target.countType === "CALENDAR" ? "corridos" : "úteis"}; feriados forenses e recesso considerados.` }, { sourceNoticeId: target.noticeId });
      return { existing: null, created };
    }, { timeout: 30_000, maxWait: 10_000 });
    if (existing) {
      await db.noticeWhatsappAsk.update({ where: { id: target.id }, data: { status: "DUPLICATE", deadlineId: existing.id } });
      await reply(`Este prazo já existe: ${existing.title}, vence ${br(dateToYmd(existing.dueDate))}. Não criei outro. Se for um ato diferente, crie pela Central Judicial.`);
      return true;
    }
    const d = created!;
    let validated = false;
    if (can(ctx, "deadlines:validate")) {
      await validateDeadline(ctx, d.id);
      validated = true;
    }
    await db.noticeWhatsappAsk.update({ where: { id: target.id }, data: { status: "APPROVED", deadlineId: d.id } });
    await db.noticeEvent.create({ data: { organizationId, noticeId: target.noticeId, kind: "STATUS", actorId: ctx.userId, data: { action: "deadline_from_whatsapp", deadlineId: d.id } as never } });
    await reply(`Prazo criado${validated ? " e validado" : " (a validar no sistema)"}: ${target.title}, vence ${br(dateToYmd(target.dueDate))}. Para marcar a publicação como tratada, abra a Central.`);
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    await db.noticeWhatsappAsk.update({ where: { id: target.id }, data: { status: "FAILED", error: msg.slice(0, 300) } });
    await reply(`Não consegui criar o prazo: ${msg.slice(0, 160)} Abra a publicação na Central Judicial.`, true);
  }
  return true;
}
