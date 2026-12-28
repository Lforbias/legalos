import { cnjFromDigits, kindFromSource, KIND_LABEL } from "@/lib/judicial/communication";
import { getConnector } from "@/lib/judicial/catalog";
import type { NormalizedCommunication, NoticePage, NoticeQuery, NoticeSourceAdapter, OperationFailure, OperationResult } from "@/lib/judicial/contracts";
import { checkDjenAvailability, defaultHttp, DjenError, fetchDjenPage, type DjenHttp, type DjenItem, type DjenRef } from "./client";

/** Item do DJEN → comunicação normalizada. A origem é SEMPRE publicação do DJEN (nunca intimação privada). */
export function normalizeDjenItem(it: DjenItem): NormalizedCommunication {
  const kind = kindFromSource(it.tipoDocumento, it.tipoComunicacao);
  const cnj = cnjFromDigits(it.numeroProcesso);
  return {
    origin: "DJEN_PUBLICATION",
    sourceSystem: "djen",
    officialId: it.id,
    courtCode: it.tribunal ? it.tribunal.slice(0, 20) : null,
    cnj,
    kind,
    title: `${KIND_LABEL[kind]} (DJEN)${cnj ? ` — processo ${cnj}` : ""}`.slice(0, 200),
    content: it.texto,
    publishedOn: it.disponibilizadoEm,
    orgao: it.orgao,
    classe: it.classe,
    link: it.link,
    cancelled: it.cancelada,
    rawHash: it.rawHash,
    officialHash: it.hash,
  };
}

const fail = (e: unknown): OperationFailure => {
  if (e instanceof DjenError) return { ok: false, code: e.code, message: e.message, retryable: e.retryable, ...(e.retryAfterSec ? { retryAfterSec: e.retryAfterSec } : {}) };
  return { ok: false, code: "INTERNAL", message: "Falha inesperada ao consultar o DJEN.", retryable: true };
};

/** Além do contrato comum, o DJEN informa quais itens não leu e se a fonte pediu para ir devagar. */
type DjenNoticePage = OperationResult<NoticePage & { skippedRefs: DjenRef[]; throttled: boolean }>;
export type DjenNoticeAdapter = Omit<NoticeSourceAdapter, "listNotices"> & { listNotices(q: NoticeQuery): Promise<DjenNoticePage> };

/** Adaptador do DJEN no contrato do motor. Só implementa o que o catálogo declara: checkAvailability e listNotices. */
export function createDjenAdapter(http: DjenHttp = defaultHttp, opts: { pauseMs?: number } = {}): DjenNoticeAdapter {
  const descriptor = getConnector("djen")!;
  return {
    descriptor,
    async checkAvailability(probe) {
      const today = new Date().toISOString().slice(0, 10);
      try {
        // Consulta mínima (1 item, 1 dia) com a PRÓPRIA identidade monitorada: valida o serviço e o formato da resposta.
        const r = await checkDjenAvailability({ numeroOab: probe.oabNumber, ufOab: probe.oabUf, inicio: today, fim: today }, http);
        return { ok: true, latencyMs: r.latencyMs, detail: "O serviço respondeu à consulta com o formato esperado." };
      } catch (e) {
        return fail(e);
      }
    },
    async listNotices(q: NoticeQuery) {
      try {
        const who = q.text ? { texto: q.text } : { numeroOab: q.oabNumber, ufOab: q.oabUf };
        const p = await fetchDjenPage({ ...who, inicio: q.from, fim: q.to, ...(q.courtCode ? { siglaTribunal: q.courtCode } : {}) }, q.page, http, { pauseMs: opts.pauseMs, pageSize: q.pageSize });
        return { ok: true, items: p.items.map(normalizeDjenItem), unparsed: p.skipped, skippedRefs: p.skippedRefs, throttled: p.throttled, rawCount: p.rawCount, reportedTotal: p.reportedTotal, hasMore: p.hasMore };
      } catch (e) {
        return fail(e);
      }
    },
  };
}
