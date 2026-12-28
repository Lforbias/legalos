import { fetchDjenPage, defaultHttp, djenHasNext, djenSleep, DjenError, type DjenHttp } from "@/lib/djen/client";
import { db } from "@/lib/db/client";
import { addDays, todayYmd } from "@/lib/dates/ymd";
import { IMPORT_MAX } from "@/lib/case-import";
import { UFS } from "@/lib/mni/tribunals";
import { ConflictError, ValidationError } from "@/lib/permissions/check";
import { limiters } from "@/lib/security/rate-limit";
import { formatCnj, isValidCnj, onlyDigits } from "@/lib/validation/br-documents";
import { assertCan, type TenantContext } from "@/server/context";
import { audit } from "./audit.service";
import { createImportBatch } from "./case-import.service";
import { createMonitor, setMonitorEnabled, syncDjen } from "./djen.service";

/**
 * "Digite a OAB": consulta o Diário (DJEN, público) dos últimos 30 dias e mostra os PROCESSOS COM PUBLICAÇÃO RECENTE
 * — não é a carteira (parados e em segredo podem faltar) e não há conferência de que a OAB é de quem digitou.
 * Por isso: só para quem está logado, com limite de consultas, sem partes nem teor, e nada é gravado antes de a pessoa marcar.
 */

export const PREVIEW_DAYS = 30;
const MAX_PAGES = 10;

export type OabProcess = { number: string; court: string | null; unit: string | null; kind: string | null; lastDate: string | null; publications: number; registered: boolean };

function cleanOab(input: { oabNumber: string; oabUf: string }) {
  const oabNumber = onlyDigits(input.oabNumber).replace(/^0+/, "");
  if (!/^\d{1,7}$/.test(oabNumber)) throw new ValidationError("Informe o número da OAB (somente dígitos).", { oabNumber: ["Número inválido."] });
  const oabUf = input.oabUf.trim().toUpperCase();
  if (!UFS.includes(oabUf)) throw new ValidationError("Selecione a seccional (UF) da OAB.", { oabUf: ["UF inválida."] });
  return { oabNumber, oabUf };
}

export async function previewByOab(ctx: TenantContext, input: { oabNumber: string; oabUf: string }, opts: { http?: DjenHttp; pauseMs?: number; now?: Date } = {}) {
  assertCan(ctx, "cases:write");
  const { oabNumber, oabUf } = cleanOab(input);
  if (!limiters.oabPreview.check(`org:${ctx.organizationId}`) || !limiters.oabPreview.check(`user:${ctx.userId}`)) throw new ConflictError("Muitas consultas em pouco tempo. Tente de novo em uma hora.");
  const to = todayYmd(ctx.timezone, opts.now);
  const from = addDays(to, -PREVIEW_DAYS);
  const found = new Map<string, Omit<OabProcess, "registered">>();
  let publications = 0;
  let truncated = false;
  try {
    let fetched = 0;
    let pause = opts.pauseMs ?? 500;
    const seen = new Set<string>();
    for (let page = 1; ; page++) {
      if (page > 1 && pause) await djenSleep(pause);
      const r = await fetchDjenPage({ numeroOab: oabNumber, ufOab: oabUf, inicio: from, fim: to }, page, opts.http ?? defaultHttp, { pauseMs: opts.pauseMs, retries: 1 });
      if (r.throttled) pause = Math.min(8000, pause * 4);
      if (r.items.length && r.items.every((it) => seen.has(it.id))) { truncated ||= r.reportedTotal !== null && fetched < r.reportedTotal; break; }
      fetched += r.rawCount;
      if (r.skipped) truncated = true;
      for (const it of r.items) {
        seen.add(it.id);
        const d = it.numeroProcesso;
        if (it.cancelada || !d || d.length !== 20) continue;
        const number = formatCnj(`${d.slice(0, 7)}-${d.slice(7, 9)}.${d.slice(9, 13)}.${d[13]}.${d.slice(14, 16)}.${d.slice(16)}`);
        if (!isValidCnj(number)) continue;
        publications++;
        const cur = found.get(number);
        const newer = !cur || (it.disponibilizadoEm ?? "") > (cur.lastDate ?? "");
        found.set(number, { number, court: newer ? it.tribunal : cur.court, unit: newer ? it.orgao : cur.unit, kind: newer ? it.classe : cur.kind, lastDate: newer ? it.disponibilizadoEm : cur.lastDate, publications: (cur?.publications ?? 0) + 1 });
      }
      if (!djenHasNext(r, fetched)) { truncated ||= r.reportedTotal !== null && fetched < r.reportedTotal; break; }
      if (page >= MAX_PAGES) { truncated = true; break; }
    }
  } catch (e) {
    if (e instanceof DjenError) throw new ConflictError(e.message);
    throw e;
  }
  const numbers = [...found.keys()];
  const existing = numbers.length ? await db.case.findMany({ where: { organizationId: ctx.organizationId, deletedAt: null, number: { in: numbers } }, select: { number: true } }) : [];
  const registered = new Set(existing.map((c) => c.number));
  const processes: OabProcess[] = [...found.values()].sort((a, b) => (b.lastDate ?? "").localeCompare(a.lastDate ?? "")).map((p) => ({ ...p, registered: registered.has(p.number) }));
  await audit({ action: "djen.oab_preview", organizationId: ctx.organizationId, userId: ctx.userId, resourceType: "djen_monitor", metadata: { oabUf, oabNumber, processes: processes.length }, meta: ctx.meta });
  return { oabNumber, oabUf, from, to, publications, truncated, processes };
}

/**
 * Cadastra os processos marcados (pela importação em lote já existente) e, se pedido, passa a acompanhar a OAB no Diário,
 * trazendo as publicações dos 30 dias para a caixa. Falha no Diário não desfaz os cadastros.
 */
export async function importFromOab(ctx: TenantContext, input: { oabNumber: string; oabUf: string; numbers: string[]; follow: boolean }, opts: { http?: DjenHttp; pauseMs?: number } = {}) {
  assertCan(ctx, "cases:write");
  const { oabNumber, oabUf } = cleanOab(input);
  if (input.numbers.length > IMPORT_MAX) throw new ValidationError(`Marque no máximo ${IMPORT_MAX} processos por vez.`);
  if (!input.numbers.length && !input.follow) throw new ValidationError("Marque ao menos um processo.");
  const batch = input.numbers.length
    ? await createImportBatch(ctx, { numbers: input.numbers.join("\n"), clientId: "", clientRole: "PLAINTIFF", datajud: false, autos: false, updateExisting: false })
    : null;
  let followed = false;
  let followError: string | null = null;
  if (input.follow) {
    try {
      const current = await db.djenMonitor.findFirst({ where: { organizationId: ctx.organizationId, kind: "OAB", oabNumber, oabUf }, select: { id: true, enabled: true } });
      // quem marcou "acompanhar" quer receber: um monitoramento desligado volta a ligar
      if (current && !current.enabled) await setMonitorEnabled(ctx, current.id, true);
      const monitor = current ?? (await createMonitor(ctx, { label: `OAB ${oabUf} ${oabNumber}`, oabNumber, oabUf }));
      followed = true;
      const r = await syncDjen(ctx, monitor.id, { days: PREVIEW_DAYS, http: opts.http, pauseMs: opts.pauseMs });
      if (!r.complete) followError = "As publicações chegaram só em parte. Veja o aviso na tela de Publicações.";
    } catch (e) {
      followError = e instanceof ConflictError || e instanceof ValidationError ? e.message : "Não foi possível trazer as publicações agora.";
    }
  }
  return { created: batch?.created ?? 0, total: batch?.total ?? 0, batchId: batch?.id ?? null, followed, followError };
}

/** OAB já informada pela pessoa (cadastro inicial ou Profissionais), para preencher a tela. */
export async function myOab(ctx: TenantContext) {
  assertCan(ctx, "cases:write");
  const p = await db.professionalIdentity.findFirst({ where: { organizationId: ctx.organizationId, userId: ctx.userId }, orderBy: { createdAt: "asc" }, select: { oabNumber: true, oabUf: true } });
  return p ? { oabNumber: p.oabNumber, oabUf: p.oabUf } : null;
}

/** Cartão do painel: só para escritório que ainda não tem nenhum processo. */
export async function shouldOfferOab(ctx: TenantContext) {
  if (!ctx.permissions.has("cases:write")) return false;
  return (await db.case.count({ where: { organizationId: ctx.organizationId } })) === 0;
}
