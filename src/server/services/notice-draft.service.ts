import { db } from "@/lib/db/client";
import { maskSensitive } from "@/lib/ai/mask";
import { deadlineSuggestion } from "@/lib/notices/triage-rules";
import { ValidationError } from "@/lib/permissions/check";
import { assertCan, can, type TenantContext } from "@/server/context";
import { aiRun, DRAFT_BANNER, gate, SAFETY, stripUnverifiedCitations } from "./ai-tools.service";
import { buildCaseContext } from "./ai.service";
import { audit } from "./audit.service";
import { getCentralNotice } from "./central-judicial.service";

/**
 * Intimação → minuta: a IA lê a publicação, a decisão inteira que estiver nos autos (texto extraído dos documentos do
 * processo), o histórico do processo e o modelo do escritório para aquele tipo de peça, e devolve: o que foi decidido,
 * o que fazer e em que prazo, e a minuta. Sempre rascunho, revisado por advogado.
 */

const DECISION_RE = /decis|despacho|senten|ac[oó]rd|ata de audi|julg/i;

async function decisionTexts(ctx: TenantContext, caseId: string, maxChars = 14_000) {
  if (!can(ctx, "documents:read")) return [];
  const docs = await db.document.findMany({ where: { caseId, organizationId: ctx.organizationId, deletedAt: null }, orderBy: { createdAt: "desc" }, take: 60, select: { id: true, name: true, currentVersion: true } });
  const wanted = docs.filter((d) => DECISION_RE.test(d.name)).slice(0, 4);
  if (!wanted.length) return [];
  const texts = await db.documentText.findMany({ where: { organizationId: ctx.organizationId, status: "EXTRACTED", documentId: { in: wanted.map((d) => d.id) } }, select: { documentId: true, version: true, content: true } });
  const out: { name: string; text: string }[] = [];
  let left = maxChars;
  for (const d of wanted) {
    const t = texts.find((x) => x.documentId === d.id && x.version === d.currentVersion);
    if (!t || left <= 500) continue;
    const piece = t.content.slice(0, Math.min(left, 9_000));
    out.push({ name: d.name, text: piece });
    left -= piece.length;
  }
  return out;
}

async function officeModel(ctx: TenantContext, hints: string[]) {
  const ts = await db.documentTemplate.findMany({ where: { organizationId: ctx.organizationId, active: true, deletedAt: null }, select: { name: true, category: true, body: true }, take: 200 });
  const norm = (s: string) => s.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();
  const hs = hints.filter(Boolean).map(norm);
  const hit = ts.find((t) => hs.some((h) => norm(`${t.name} ${t.category ?? ""}`).includes(h)));
  return hit ? { name: hit.name, body: hit.body.slice(0, 6_000) } : null;
}

function section(text: string, title: string, next: string[]): string {
  const re = new RegExp(`###\\s*${title}[^\\n]*\\n([\\s\\S]*?)(?=###\\s*(?:${next.join("|")})|$)`, "i");
  return (re.exec(text)?.[1] ?? "").trim();
}

export async function draftFromNotice(ctx: TenantContext, noticeId: string) {
  assertCan(ctx, "cases:read");
  await gate(ctx);
  const n = await getCentralNotice(ctx, noticeId);
  if (!n.caseId) throw new ValidationError("Vincule a publicação a um processo para a IA ler o histórico e os autos.");
  const sug = deadlineSuggestion(`${n.title}\n${n.content}`, { court: [n.courtCode, n.court].filter(Boolean).join(" ") });
  const [{ context }, decisions, model] = await Promise.all([
    buildCaseContext(ctx, n.caseId),
    decisionTexts(ctx, n.caseId),
    officeModel(ctx, [sug.actLabel ?? "", sug.kind === "Manifestação" ? "manifesta" : sug.kind]),
  ]);
  const system = `Você é advogado(a) sênior de um escritório brasileiro e prepara o trabalho a partir de uma intimação, para outro advogado revisar.
${SAFETY}
Regras específicas:
- Leia a <publicacao> e, quando houver, a <decisao> (texto dos autos), que é mais completa que a publicação.
- Não cite jurisprudência com número, relator ou data. Se precisar, escreva [PESQUISAR JURISPRUDÊNCIA SOBRE: tema].
- Onde faltar dado, escreva [PREENCHER: o que falta].
- Prazo: só repita o que o texto disser; a sugestão das regras do sistema é "${sug.days ? `${sug.days} ${sug.countType === "CALENDAR" ? "dias corridos" : "dias úteis"}${sug.actLabel ? ` (${sug.actLabel})` : ""}` : "não identificada"}". Se discordar, explique.
${model ? `- Siga a estrutura, o tom e as expressões do <modelo_do_escritorio> (é o padrão da casa), adaptando ao caso.` : "- Estrutura: endereçamento, qualificação, fatos, fundamentos, pedidos. Sem assinatura."}
Responda EXATAMENTE com estas três seções, nesta ordem:
### O QUE FOI DECIDIDO
(3 a 6 tópicos curtos, em linguagem clara, com o que é favorável e desfavorável ao nosso cliente)
### O QUE FAZER
(a providência e a peça cabível, o prazo e por quê; riscos; se não houver nada a fazer, diga)
### MINUTA
(a peça completa, ou "Sem minuta: não há providência a tomar.")`;
  const user = [
    `<publicacao>\n${n.courtCode ?? n.court ?? ""} · processo ${n.caseNumber ?? "—"}\n${maskSensitive(n.content).slice(0, 8_000)}\n</publicacao>`,
    ...decisions.map((d) => `<decisao nome="${d.name.replace(/"/g, "'")}">\n${maskSensitive(d.text)}\n</decisao>`),
    model ? `<modelo_do_escritorio nome="${model.name.replace(/"/g, "'")}">\n${model.body}\n</modelo_do_escritorio>` : "",
    `<contexto>\n${context}\n</contexto>`,
  ].filter(Boolean).join("\n\n");
  const c = await aiRun(ctx, "notice_draft", n.caseId, system, user, 5000);
  const clean = stripUnverifiedCitations(c.text).text;
  const decided = section(clean, "O QUE FOI DECIDIDO", ["O QUE FAZER", "MINUTA"]);
  const todo = section(clean, "O QUE FAZER", ["MINUTA"]);
  const minutaRaw = section(clean, "MINUTA", ["$^"]) || (decided || todo ? "" : clean);
  const minuta = minutaRaw ? `${DRAFT_BANNER}\n\n${minutaRaw}` : "";
  if (minuta) {
    const data = { summary: decided.slice(0, 2000), requirement: todo.slice(0, 1000) || sug.requirement, actKey: null, days: sug.days, countType: sug.countType, dueDate: null, minuta: minuta.slice(0, 30_000), source: "AI" };
    const existing = await db.noticeTriage.findUnique({ where: { noticeId } });
    if (!existing) await db.noticeTriage.create({ data: { ...data, organizationId: ctx.organizationId, noticeId, createdById: ctx.userId } });
    else if (existing.status === "DRAFT") await db.noticeTriage.update({ where: { noticeId }, data });
  }
  await audit({ action: "ai.notice_draft", organizationId: ctx.organizationId, userId: ctx.userId, resourceType: "court_notice", resourceId: noticeId, metadata: { decisions: decisions.length, model: model?.name ?? null }, meta: ctx.meta });
  return { decided, todo, minuta, caseId: n.caseId, sources: { decisions: decisions.map((d) => d.name), model: model?.name ?? null }, tokens: c.inputTokens + c.outputTokens };
}

/** Última minuta guardada desta publicação (para reabrir sem gastar IA de novo). */
export async function savedNoticeDraft(ctx: TenantContext, noticeId: string) {
  assertCan(ctx, "cases:read");
  const t = await db.noticeTriage.findFirst({ where: { noticeId, organizationId: ctx.organizationId, source: "AI" }, select: { summary: true, requirement: true, minuta: true, createdAt: true } });
  return t ? { decided: t.summary, todo: t.requirement, minuta: t.minuta ?? "", at: t.createdAt.toISOString() } : null;
}
