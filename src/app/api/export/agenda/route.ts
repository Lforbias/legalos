import { NextResponse, type NextRequest } from "next/server";
import { formatDateTime } from "@/lib/dates/format";
import { formatYmd, isYmd } from "@/lib/dates/ymd";
import { db } from "@/lib/db/client";
import { ForbiddenError } from "@/lib/permissions/check";
import { toPdfTable } from "@/lib/reports/pdf-table";
import { toXlsx, XLSX_MIME } from "@/lib/reports/xlsx";
import { RateLimiter } from "@/lib/security/rate-limit";
import { can } from "@/server/context";
import { errorResponse } from "@/server/http";
import { ACTIVITY_STATUS_FILTERS, ACTIVITY_TYPES, listActivities, type ActivityStatusFilter, type ActivityType } from "@/server/services/activity.service";
import { audit } from "@/server/services/audit.service";
import { getTenant } from "@/server/session";

export const dynamic = "force-dynamic";
const limiter = new RateLimiter(10, 60_000);
const MAX = 5000;
const KIND = { TASK: "Tarefa", DEADLINE: "Prazo", EVENT: "Evento" } as const;
const STATUS = { TODO: "A fazer", IN_PROGRESS: "Em andamento", WAITING: "Aguardando", DONE: "Concluído", CANCELED: "Cancelado" } as const;

/** Agenda com os filtros da tela em Excel (padrão) ou PDF (`formato=pdf`). Auditada. */
export async function GET(req: NextRequest) {
  try {
    const tenant = await getTenant();
    if (!tenant) return NextResponse.json({ error: "Sessão inválida ou expirada." }, { status: 401 });
    const { ctx } = tenant;
    if (!can(ctx, "deadlines:read") && !can(ctx, "tasks:read")) throw new ForbiddenError("Sem acesso à agenda.");
    if (!limiter.check(ctx.userId)) return NextResponse.json({ error: "Muitas exportações. Aguarde um instante." }, { status: 429 });
    const sp = req.nextUrl.searchParams;
    const ymd = (k: string) => { const v = sp.get(k); return v && isYmd(v) ? v : undefined; };
    const types = (sp.get("tipos") ?? "").split(",").filter((t): t is ActivityType => (ACTIVITY_TYPES as readonly string[]).includes(t));
    const raw = sp.get("status") ?? "open";
    const status = (ACTIVITY_STATUS_FILTERS as readonly string[]).includes(raw) ? (raw as ActivityStatusFilter) : "open";
    const data = await listActivities(ctx, {
      from: ymd("de"), to: ymd("ate"), types: types.length ? types : undefined, status,
      assigneeId: sp.get("responsavel") || undefined, openEnded: sp.get("atrasados") === "1",
    }, { take: MAX, search: sp.get("q") ?? undefined });
    const headers = ["Data", "Hora", "Tipo", "Título", "Processo", "Responsável", "Situação"];
    const rows = data.items.map((i) => [
      i.date ? formatYmd(i.date) : "Sem data", i.time ?? "", i.hearing ? "Audiência" : KIND[i.kind], i.title,
      i.caseTitle ?? "", i.assigneeName ?? "Sem responsável", i.originalStatus === "DRAFT" ? "Aguardando validação" : STATUS[i.status],
    ]);
    if (data.truncated) rows.push([`Lista cortada em ${MAX} de ${data.total} itens. Use os filtros.`, "", "", "", "", "", ""]);
    await audit({ action: "agenda.export", organizationId: ctx.organizationId, userId: ctx.userId, resourceType: "agenda_event", metadata: { rows: data.items.length }, meta: ctx.meta });
    const base = `agenda-${new Date().toISOString().slice(0, 10)}`;
    const common = { "cache-control": "no-store", "x-content-type-options": "nosniff" };
    if (sp.get("formato") === "pdf") {
      // no papel, quem lê precisa saber de quem é, de quando e o que foi filtrado
      const assigneeId = sp.get("responsavel");
      const [org, member] = await Promise.all([
        db.organization.findUniqueOrThrow({ where: { id: ctx.organizationId }, select: { name: true } }),
        assigneeId && /^[0-9a-f-]{36}$/i.test(assigneeId) ? db.membership.findFirst({ where: { organizationId: ctx.organizationId, userId: assigneeId }, select: { user: { select: { name: true } } } }) : null,
      ]);
      const [de, ate] = [ymd("de"), ymd("ate")];
      const period = de && ate ? (de === ate ? `Agenda de ${formatYmd(de)}` : `Agenda de ${formatYmd(de)} a ${formatYmd(ate)}`) : de ? `Agenda a partir de ${formatYmd(de)}` : ate ? `Agenda até ${formatYmd(ate)}` : "Agenda (todas as datas)";
      const subtitle = [
        org.name, period,
        member ? `Responsável: ${member.user.name}` : "Todos os responsáveis",
        sp.get("q") ? `Busca: ${sp.get("q")}` : null,
        `emitido em ${formatDateTime(new Date(), ctx.timezone)}`,
      ].filter(Boolean).join(" · ");
      const pdf = await toPdfTable("Agenda", headers, rows, [58, 34, 52, 220, 200, 110, 90], subtitle);
      return new NextResponse(new Uint8Array(pdf), { status: 200, headers: { ...common, "content-type": "application/pdf", "content-disposition": `attachment; filename="${base}.pdf"` } });
    }
    const buf = await toXlsx("Agenda", headers, rows);
    return new NextResponse(new Uint8Array(buf), { status: 200, headers: { ...common, "content-type": XLSX_MIME, "content-disposition": `attachment; filename="${base}.xlsx"` } });
  } catch (err) {
    if (err instanceof ForbiddenError) return NextResponse.json({ error: err.message }, { status: 403 });
    return errorResponse(err);
  }
}
