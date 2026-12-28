import { z } from "zod";
import { db } from "@/lib/db/client";
import { addDays, todayYmd } from "@/lib/dates/ymd";
import { utcToZoned } from "@/lib/dates/zoned";
import { can, type TenantContext } from "@/server/context";
import type { PermissionKey } from "@/lib/permissions/catalog";
import { listEvents } from "./agenda.service";
import { caseVisibility } from "./case.service";
import { conversationVisibility } from "./chat-visibility";
import { visibility as noticeVisibility } from "./notice.service";
import { listTasks } from "./task.service";
import type { ToolDef } from "./rute-tools.service";

/**
 * Relatório do dia: lista o que há, por seção, direto do banco. Nada é escolhido nem resumido por IA,
 * e nenhuma seção é cortada em silêncio: devolve o total e pagina até o fim.
 */
const SECTIONS = ["agenda", "tarefas", "prazos", "intimacoes", "movimentacoes", "processos_novos", "mensagens"] as const;
type Section = (typeof SECTIONS)[number];
const PAGE = 40;
const NEEDS: Record<Section, PermissionKey> = { agenda: "deadlines:read", tarefas: "tasks:read", prazos: "deadlines:read", intimacoes: "inbox:read", movimentacoes: "cases:read", processos_novos: "cases:read", mensagens: "whatsapp:read" };

const clip = (s: string | null | undefined, n: number) => (s ? s.replace(/\s+/g, " ").trim().slice(0, n) : "");
const day = (d: Date | null | undefined) => (d ? d.toISOString().slice(0, 10) : null);
type Page = { total: number; itens: unknown[] };

async function section(ctx: TenantContext, name: Section, since: Date, skip: number): Promise<Page> {
  const org = ctx.organizationId;
  const today = todayYmd(ctx.timezone);
  const visibleCase = { deletedAt: null, AND: [caseVisibility(ctx)] };
  const local = (d: Date) => { const z = utcToZoned(d, ctx.timezone); return `${z.ymd} ${z.hhmm}`; };
  const page = <T>(rows: T[]) => ({ total: rows.length, itens: rows.slice(skip, skip + PAGE) });

  if (name === "agenda") {
    const rows = await listEvents(ctx, today, addDays(today, 1));
    return page(rows.map((e) => ({ data: e.date, hora: e.allDay ? "dia todo" : e.startTime, titulo: clip(e.title, 120), processo: clip(e.case?.title, 80), cliente: clip(e.client?.name, 80), local: clip(e.location, 80) })));
  }
  if (name === "tarefas") {
    const r = await listTasks(ctx, { assigneeId: ctx.userId });
    return { total: r.total, itens: r.items.slice(skip, skip + PAGE).map((t) => ({ titulo: clip(t.title, 120), vencimento: day(t.dueDate), atrasada: Boolean(t.dueDate && day(t.dueDate)! < today), processo: clip(t.case?.title, 80) })) };
  }
  if (name === "prazos") {
    // vencidos ainda em aberto e os próximos 7 dias
    const where = { organizationId: org, status: { in: ["DRAFT" as const, "VALIDATED" as const] }, dueDate: { lte: new Date(`${addDays(today, 7)}T00:00:00Z`) }, case: visibleCase };
    const [total, rows] = await Promise.all([db.deadline.count({ where }), db.deadline.findMany({ where, orderBy: [{ dueDate: "asc" }, { id: "asc" }], skip, take: PAGE, select: { title: true, status: true, dueDate: true, case: { select: { title: true } } } })]);
    return { total, itens: rows.map((d) => ({ titulo: clip(d.title, 120), vencimento: day(d.dueDate), vencido: day(d.dueDate)! < today, rascunho: d.status === "DRAFT", processo: clip(d.case?.title, 80) })) };
  }
  if (name === "intimacoes") {
    const where = { AND: [{ organizationId: org, deletedAt: null, OR: [{ createdAt: { gte: since } }, { status: "NEW" as const }] }, noticeVisibility(ctx)] };
    const [total, rows] = await Promise.all([db.courtNotice.count({ where }), db.courtNotice.findMany({ where, orderBy: [{ createdAt: "desc" }, { id: "desc" }], skip, take: PAGE, select: { title: true, caseNumber: true, court: true, status: true, createdAt: true } })]);
    return { total, itens: rows.map((n) => ({ titulo: clip(n.title, 140), processo: n.caseNumber ?? "", tribunal: n.court ?? "", nova: n.status === "NEW", chegou: local(n.createdAt) })) };
  }
  if (name === "movimentacoes") {
    const where = { organizationId: org, createdAt: { gte: since }, case: visibleCase };
    const [total, rows] = await Promise.all([db.caseEvent.count({ where }), db.caseEvent.findMany({ where, orderBy: [{ createdAt: "desc" }, { id: "desc" }], skip, take: PAGE, select: { title: true, source: true, occurredAt: true, case: { select: { title: true, number: true } } } })]);
    return { total, itens: rows.map((e) => ({ processo: clip(e.case.title, 90), numero: e.case.number ?? "", titulo: clip(e.title, 160), data: local(e.occurredAt), origem: e.source })) };
  }
  if (name === "processos_novos") {
    const where = { organizationId: org, createdAt: { gte: since }, ...visibleCase };
    const [total, rows] = await Promise.all([db.case.count({ where }), db.case.findMany({ where, orderBy: [{ createdAt: "desc" }, { id: "desc" }], skip, take: PAGE, select: { title: true, number: true, court: true } })]);
    return { total, itens: rows.map((c) => ({ titulo: clip(c.title, 120), numero: c.number ?? "", tribunal: c.court ?? "" })) };
  }
  // mensagens: uma linha por conversa com mensagem recebida no período (só WhatsApp; histórico importado não conta)
  const received = { organizationId: org, direction: "IN", historical: false, deletedAt: null, createdAt: { gte: since } };
  const where = { AND: [{ organizationId: org, messages: { some: received } }, conversationVisibility(ctx)] };
  const [total, rows] = await Promise.all([
    db.whatsappConversation.count({ where }),
    db.whatsappConversation.findMany({ where, orderBy: [{ lastMessageAt: "desc" }, { id: "asc" }], skip, take: PAGE, select: { id: true, contactName: true, client: { select: { name: true } }, _count: { select: { messages: { where: received } } }, messages: { where: received, orderBy: { createdAt: "desc" }, take: 1, select: { body: true, type: true, createdAt: true } } } }),
  ]);
  return { total, itens: rows.map((c) => ({ conversaId: c.id, nome: clip(c.client?.name ?? c.contactName, 80) || "Sem nome", quantas: c._count.messages, ultima: clip(c.messages[0]?.body, 160) || `(${c.messages[0]?.type ?? "mensagem"})`, quando: c.messages[0] ? local(c.messages[0].createdAt) : "" })) };
}

const input = z.object({ secao: z.enum(SECTIONS), desde: z.iso.datetime({ offset: true }).optional(), pagina: z.coerce.number().int().min(1).max(100).default(1) });

export const REPORT_TOOLS: ToolDef[] = [{
  name: "relatorio_do_dia", title: "Relatório do dia", scope: "read", permission: "ai:use",
  description: "Lista completa de uma seção para o relatório diário: agenda (hoje e amanhã), tarefas (as minhas, em aberto), prazos (vencidos e próximos 7 dias), intimacoes, movimentacoes, processos_novos ou mensagens (WhatsApp recebidas). 'desde' limita as novidades (padrão: últimas 24 h; no máximo 7 dias). Devolve total e tem_mais.",
  input: { type: "object", properties: { secao: { type: "string", enum: [...SECTIONS] }, desde: { type: "string", description: "data e hora ISO" }, pagina: { type: "integer", minimum: 1 } }, required: ["secao"] },
  schema: input,
  run: async (ctx, raw) => {
    const a = input.parse(raw);
    if (!can(ctx, NEEDS[a.secao])) return { secao: a.secao, sem_permissao: true, total: 0, itens: [], tem_mais: false };
    const now = Date.now();
    const since = new Date(Math.min(now, Math.max(now - 7 * 86_400_000, a.desde ? Date.parse(a.desde) : now - 86_400_000)));
    const skip = (a.pagina - 1) * PAGE;
    const r = await section(ctx, a.secao, since, skip);
    // só há próxima página enquanto esta vier cheia: listas com teto (agenda, tarefas) não ficam em laço
    return { secao: a.secao, total: r.total, itens: r.itens, tem_mais: r.itens.length === PAGE && skip + PAGE < r.total };
  },
}];
