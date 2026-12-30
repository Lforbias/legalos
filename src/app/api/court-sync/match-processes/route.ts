import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { RateLimiter } from "@/lib/security/rate-limit";
import { db } from "@/lib/db/client";
import { errorResponse, isSameOrigin } from "@/server/http";
import { getTenant } from "@/server/session";
import { authenticateApiKey } from "@/server/services/apikey.service";
import { createCase } from "@/server/services/case.service";
import { assertCan, can } from "@/server/context";
import { courtFromCnj } from "./court";

export const dynamic = "force-dynamic";
const limiter = new RateLimiter(30, 60_000);
const bodySchema = z.object({
  processNumbers: z.array(z.string().min(1).max(80)).min(1).max(500),
  createMissing: z.boolean().optional().default(false),
}).strict();

function digits(value: string) { return value.replace(/\D/g, ""); }
function formattedCnj(value: string) {
  return `${value.slice(0, 7)}-${value.slice(7, 9)}.${value.slice(9, 13)}.${value.slice(13, 14)}.${value.slice(14, 16)}.${value.slice(16)}`;
}

/** Matches a connector's discovered CNJ list and can register missing public cases in this tenant. */
export async function POST(req: NextRequest) {
  try {
    if (process.env.COURT_SYNC_INGEST_ENABLED !== "1") {
      return NextResponse.json({ error: "A entrada de sincronizações judiciais está desativada." }, { status: 404 });
    }
    const correlationId = crypto.randomUUID();
    const header = req.headers.get("authorization") ?? "";
    const token = /^Bearer\s+(\S+)$/i.exec(header)?.[1];
    const principal = token ? await authenticateApiKey(token, {
      ipAddress: req.headers.get("x-forwarded-for")?.split(",")[0]?.trim(),
      userAgent: req.headers.get("user-agent"), correlationId,
    }) : null;
    let ctx;
    if (token) {
      if (!principal) return NextResponse.json({ error: "Chave de API inválida, expirada ou revogada." }, { status: 401 });
      if (!principal.scopes.has("court:sync")) return NextResponse.json({ error: "A chave não tem o escopo court:sync." }, { status: 403 });
      ctx = principal.ctx;
    } else {
      if (!isSameOrigin(req)) return NextResponse.json({ error: "Origem não permitida." }, { status: 403 });
      const tenant = await getTenant();
      if (!tenant) return NextResponse.json({ error: "Sessão inválida ou expirada." }, { status: 401 });
      ctx = tenant.ctx;
    }
    assertCan(ctx, "cases:write");
    if (!limiter.check(principal?.keyId ?? ctx.userId)) return NextResponse.json({ error: "Muitas requisições. Aguarde um instante." }, { status: 429 });

    const parsed = bodySchema.safeParse(await req.json());
    if (!parsed.success) return NextResponse.json({ error: "Envie de 1 a 500 números CNJ." }, { status: 422 });
    const unique = [...new Set(parsed.data.processNumbers.map(digits).filter((value) => value.length === 20))];
    if (!unique.length) return NextResponse.json({ error: "Nenhum número CNJ válido foi encontrado." }, { status: 422 });
    const numberVariants = [...new Set(unique.flatMap((value) => [value, formattedCnj(value)]))];
    const cases = await db.case.findMany({
      where: { organizationId: ctx.organizationId, deletedAt: null, number: { in: numberVariants } },
      select: { id: true, number: true, confidential: true, members: { where: { userId: ctx.userId }, select: { userId: true } } },
      take: 1000,
    });
    const canManage = can(ctx, "organization:manage");
    const byDigits = new Map<string, typeof cases>();
    for (const kase of cases) {
      if (!kase.number) continue;
      const key = digits(kase.number);
      byDigits.set(key, [...(byDigits.get(key) ?? []), kase]);
    }
    // Número que o escritório excluiu não é recadastrado sozinho pelo conector.
    const removedDigits = new Set(parsed.data.createMissing ? (await db.case.findMany({
      where: { organizationId: ctx.organizationId, deletedAt: { not: null }, number: { in: numberVariants } },
      select: { number: true },
    })).map((row) => digits(row.number!)) : []);
    const excluded: string[] = [];
    const matched: Array<{ processNumber: string; caseId: string }> = [];
    const ambiguous: string[] = [];
    const unmatched: string[] = [];
    const unavailable: string[] = [];
    const created: Array<{ processNumber: string; caseId: string }> = [];
    const creationFailed: Array<{ processNumber: string; message: string }> = [];
    for (const number of unique) {
      const rows = byDigits.get(number) ?? [];
      const processNumber = formattedCnj(number);
      if (rows.length === 1) {
        const row = rows[0]!;
        if (!row.confidential || canManage || row.members.length) matched.push({ processNumber, caseId: row.id });
        else unavailable.push(processNumber);
      } else if (rows.length > 1) ambiguous.push(processNumber);
      else if (!parsed.data.createMissing) unmatched.push(processNumber);
      else if (removedDigits.has(number)) excluded.push(processNumber);
      else {
        try {
          const createdCase = await createCase(ctx, {
            nature: "JUDICIAL", number: processNumber, legacyNumber: "",
            title: `Processo judicial ${processNumber}`, area: "", courtUnit: "", ...courtFromCnj(number), subject: "", claimValue: "", status: "ACTIVE", phase: "",
            distributedAt: "", confidential: false, notes: "", responsibleId: "",
            clientId: "", clientRole: "OTHER",
          });
          created.push({ processNumber, caseId: createdCase.id });
        } catch (error) {
          // A concurrent request may have registered it after the initial match.
          const existing = await db.case.findMany({
            where: { organizationId: ctx.organizationId, deletedAt: null, number: { in: [number, processNumber] } },
            select: { id: true, number: true, confidential: true, members: { where: { userId: ctx.userId }, select: { userId: true } } },
            take: 3,
          });
          if (existing.length === 1) {
            const row = existing[0]!;
            if (!row.confidential || canManage || row.members.length) matched.push({ processNumber, caseId: row.id });
            else unavailable.push(processNumber);
          } else if (existing.length > 1) ambiguous.push(processNumber);
          else {
            const message = String(error instanceof Error ? error.message : error).slice(0, 300);
            creationFailed.push({ processNumber, message });
            if (/permite até .* processos ou casos/i.test(message)) {
              for (const remaining of unique.slice(unique.indexOf(number) + 1)) unmatched.push(formattedCnj(remaining));
              break;
            }
          }
        }
      }
    }
    return NextResponse.json({ total: unique.length, matched, created, unmatched, ambiguous, unavailable, excluded, creationFailed });
  } catch (err) {
    return errorResponse(err);
  }
}
