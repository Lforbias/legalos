import { createHash } from "node:crypto";
import { db } from "@/lib/db/client";
import { addDays, todayYmd } from "@/lib/dates/ymd";
import { defaultHttp, fetchDjenPage, type DjenHttp, type DjenItem } from "@/lib/djen/client";
import { ValidationError } from "@/lib/permissions/check";
import { assertCan, type TenantContext } from "@/server/context";
import { assertCaseVisible } from "./case.service";
import { courtCodeOfCnj } from "./court-linkage.service";

/**
 * Jurimetria do juízo: pesquisa no DJEN (fonte pública) as sentenças recentes do mesmo tribunal com o tema do processo,
 * filtra pelo órgão julgador do processo (a vara) e conta o resultado. Retrato estatístico simples, com link oficial de
 * cada decisão: não é previsão do caso.
 */

const norm = (s: string) => s.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/\s+/g, " ").trim();
const CACHE_MS = 7 * 86_400_000;
const MONTHS = 6;
const PAGES_PER_MONTH = 3;

export type Outcome = "procedente" | "parcial" | "improcedente" | "extinto" | "acordo";
const OUTCOME_LABEL: Record<Outcome, string> = { procedente: "Procedente", parcial: "Parcialmente procedente", improcedente: "Improcedente", extinto: "Extinto sem mérito", acordo: "Acordo homologado" };

/** Resultado de uma sentença pelo dispositivo; null quando não é sentença de mérito reconhecível. */
export function outcomeOf(text: string): Outcome | null {
  const t = norm(text);
  if (/homologo (o )?acordo|homologad[oa] (o )?acordo/.test(t)) return "acordo";
  if (/julgo (os pedidos )?parcialmente procedente|parcialmente procedentes? (o|os) pedido|procedentes? em parte/.test(t)) return "parcial";
  if (/julgo (totalmente )?improcedente|julgo improcedentes|improcedentes? (o|os) pedido|rejeito (o|os) pedido/.test(t)) return "improcedente";
  if (/julgo (totalmente )?procedente|julgo procedentes|procedentes? (o|os) pedido|acolho (o|os) pedido/.test(t)) return "procedente";
  if (/extingo o processo sem (resolucao|julgamento) d[oe] merito|sem resolucao do merito/.test(t)) return "extinto";
  return null;
}

function sameUnit(orgao: string | null, unit: string | null): boolean {
  if (!unit) return true;
  if (!orgao) return false;
  const a = norm(orgao);
  const b = norm(unit);
  if (a.includes(b) || b.includes(a)) return true;
  // "1ª Vara do Trabalho de Campinas" × "01a VT de Campinas": número da vara + cidade
  const num = (s: string) => /(\d{1,3})\s*(a|ª|º)?\s*(vara|vt|juizado|jef)/.exec(s)?.[1]?.replace(/^0+/, "");
  const city = (s: string) => / de ([a-z ]{3,})$/.exec(s)?.[1]?.trim();
  return Boolean(num(a) && num(a) === num(b) && city(a) && city(a) === city(b));
}

export type JurimetryResult = {
  court: string; unit: string | null; theme: string; from: string; to: string; scanned: number; matched: number;
  counts: { outcome: Outcome; label: string; n: number }[]; favorableRate: number | null;
  recent: { date: string | null; outcome: Outcome; label: string; orgao: string | null; process: string | null; link: string | null; excerpt: string }[];
  note: string; cachedAt: string;
};

export async function courtJurimetry(ctx: TenantContext, caseId: string, rawTheme: string, opts: { http?: DjenHttp; now?: Date; refresh?: boolean } = {}): Promise<JurimetryResult> {
  assertCan(ctx, "cases:read");
  await assertCaseVisible(ctx, caseId);
  const c = await db.case.findFirstOrThrow({ where: { id: caseId, organizationId: ctx.organizationId }, select: { number: true, courtUnit: true, parties: { where: { isOurClient: true }, select: { role: true }, take: 1 } } });
  const court = courtCodeOfCnj(c.number);
  if (!court) throw new ValidationError("O processo precisa de um número CNJ válido para saber o tribunal.");
  const theme = rawTheme.replace(/\s+/g, " ").trim();
  if (theme.length < 4 || theme.length > 80) throw new ValidationError("Informe o tema em poucas palavras (ex.: “horas extras”, “dano moral bancário”).", { theme: ["4 a 80 caracteres."] });
  const now = opts.now ?? new Date();
  const to = todayYmd(ctx.timezone, now);
  const from = addDays(to, -30 * MONTHS);
  const key = createHash("sha256").update(`${court}|${norm(c.courtUnit ?? "")}|${norm(theme)}`).digest("hex");
  if (!opts.refresh) {
    const hit = await db.jurimetryCache.findUnique({ where: { organizationId_key: { organizationId: ctx.organizationId, key } } });
    if (hit && now.getTime() - hit.createdAt.getTime() < CACHE_MS) return hit.result as unknown as JurimetryResult;
  }

  const http = opts.http ?? defaultHttp;
  const seen = new Set<string>();
  const items: DjenItem[] = [];
  let scanned = 0;
  for (let m = 0; m < MONTHS; m++) {
    const fim = addDays(to, -30 * m);
    const inicio = addDays(fim, -29);
    for (let p = 1; p <= PAGES_PER_MONTH; p++) {
      const page = await fetchDjenPage({ texto: theme, siglaTribunal: court, inicio, fim }, p, http, { pauseMs: opts.http ? 0 : 400 });
      scanned += page.items.length;
      for (const it of page.items) if (!seen.has(it.id)) { seen.add(it.id); items.push(it); }
      if (!page.hasMore) break;
    }
  }
  const decisions = items
    .filter((it) => !it.cancelada && sameUnit(it.orgao, c.courtUnit))
    .map((it) => ({ it, outcome: outcomeOf(it.texto) }))
    .filter((x): x is { it: DjenItem; outcome: Outcome } => x.outcome !== null);
  const counts = (Object.keys(OUTCOME_LABEL) as Outcome[]).map((o) => ({ outcome: o, label: OUTCOME_LABEL[o], n: decisions.filter((d) => d.outcome === o).length })).filter((x) => x.n);
  const merit = decisions.filter((d) => d.outcome === "procedente" || d.outcome === "parcial" || d.outcome === "improcedente");
  const side = c.parties[0]?.role;
  const good = merit.filter((d) => (side === "DEFENDANT" ? d.outcome === "improcedente" : d.outcome !== "improcedente")).length;
  const result: JurimetryResult = {
    court, unit: c.courtUnit, theme, from, to, scanned, matched: decisions.length, counts,
    favorableRate: merit.length >= 5 ? good / merit.length : null,
    recent: decisions.sort((a, b) => (b.it.disponibilizadoEm ?? "").localeCompare(a.it.disponibilizadoEm ?? "")).slice(0, 12).map((d) => ({
      date: d.it.disponibilizadoEm, outcome: d.outcome, label: OUTCOME_LABEL[d.outcome], orgao: d.it.orgao, process: d.it.numeroProcesso, link: d.it.link,
      excerpt: (() => { const t = d.it.texto.replace(/\s+/g, " "); const i = norm(t).search(/julgo|homologo|extingo|rejeito|acolho/); return t.slice(Math.max(0, i - 40), Math.max(0, i - 40) + 280); })(),
    })),
    note: `Publicações do DJEN de ${court}${c.courtUnit ? ` filtradas pelo órgão “${c.courtUnit}”` : ""}, com o tema “${theme}”, nos últimos ${MONTHS} meses (até ${PAGES_PER_MONTH * 50} por mês). Conta só sentenças com dispositivo reconhecível. ${side === "DEFENDANT" ? "Favorável = improcedente (nosso cliente é réu)." : "Favorável = procedente ou parcialmente procedente (nosso cliente é autor)."} Retrato estatístico, não previsão do caso.`,
    cachedAt: now.toISOString(),
  };
  await db.jurimetryCache.upsert({ where: { organizationId_key: { organizationId: ctx.organizationId, key } }, create: { organizationId: ctx.organizationId, key, result: result as never }, update: { result: result as never, createdAt: now } });
  return result;
}
