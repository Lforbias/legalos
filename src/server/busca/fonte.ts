import "server-only";
import { defaultHttp, DjenError, djenHasNext, djenSleep, fetchDjenPage, type DjenHttp, type DjenItem, type DjenQuery } from "@/lib/djen/client";
import { RateLimiter } from "@/lib/security/rate-limit";
import { LIMITES, type Falha } from "@/lib/busca/types";
import { sql } from "@/server/audience/store";

/**
 * Acesso ao DJEN pela área pública: limites, pausa após 403/429 e cache curto.
 * Os limites são em memória (um processo). O IP de saída é o mesmo do monitoramento dos escritórios.
 */

const porIp = new RateLimiter(LIMITES.porIpPorHora, 3600_000);
const doSite = new RateLimiter(LIMITES.djenPorMinuto, 60_000);
export const remocoesPorIp = new RateLimiter(LIMITES.remocoesPorIpPorHora, 3600_000);
const emAndamento = new Map<string, Promise<unknown>>();

/** Só para os testes. */
export function zerarLimites(ip: string) {
  porIp.reset(ip);
  remocoesPorIp.reset(ip);
  doSite.reset("site");
  emAndamento.clear();
}

export const falha = (codigo: Falha["codigo"], mensagem: string, tentarEmSeg?: number): Falha => ({ ok: false, codigo, mensagem, ...(tentarEmSeg ? { tentarEmSeg } : {}) });

export class FalhaConsulta extends Error {
  constructor(public falha: Falha) {
    super(falha.mensagem);
  }
}

const PAUSADA = "A fonte oficial (Diário de Justiça Eletrônico Nacional) recusou consultas há pouco. Paramos por alguns minutos; tente mais tarde.";
const INDISPONIVEL = "Não conseguimos consultar o Diário de Justiça Eletrônico Nacional agora. Tente novamente em alguns minutos.";
export const indisponivel = () => new FalhaConsulta(falha("FONTE_INDISPONIVEL", INDISPONIVEL));

export function limiteDoVisitante(ip: string, agora: Date): Falha | null {
  return porIp.check(ip, agora.getTime()) ? null : falha("LIMITE", "Você fez muitas consultas em pouco tempo. Tente novamente em uma hora.", 3600);
}

async function pausaRestante(): Promise<number> {
  const r = await sql<{ expires_at: Date }>("SELECT expires_at FROM audience_busca_cache WHERE key='pausa' AND expires_at>now()");
  return r[0] ? Math.max(1, Math.ceil((r[0].expires_at.getTime() - Date.now()) / 1000)) : 0;
}

async function pausar(segundos: number) {
  await sql(
    "INSERT INTO audience_busca_cache(key,payload,expires_at) VALUES('pausa','{}'::jsonb,now()+($1::int * interval '1 second')) ON CONFLICT(key) DO UPDATE SET expires_at=EXCLUDED.expires_at,fetched_at=now()",
    segundos,
  );
}

/**
 * Lê até `paginas` páginas, sem repetir em erro. Em 403/429 grava a pausa e para.
 * `parcial`: a fonte tinha mais do que lemos, ou parte não pôde ser lida.
 */
export async function lerDjen(q: DjenQuery, paginas: number, agora: Date, http?: DjenHttp): Promise<{ itens: DjenItem[]; parcial: boolean }> {
  const itens = new Map<string, DjenItem>();
  let lidos = 0;
  let parcial = false;
  for (let pagina = 1; pagina <= paginas; pagina++) {
    const espera = await pausaRestante();
    if (espera) throw new FalhaConsulta(falha("FONTE_PAUSADA", PAUSADA, espera));
    if (!doSite.check("site", agora.getTime())) {
      if (pagina > 1) return { itens: [...itens.values()], parcial: true };
      throw new FalhaConsulta(falha("LIMITE", "Muita gente consultando agora. Tente novamente em um minuto.", 60));
    }
    if (pagina > 1 && !http) await djenSleep(500);
    let status = 0;
    let r;
    try {
      r = await fetchDjenPage(
        q,
        pagina,
        async (url) => {
          const res = await (http ?? defaultHttp)(url);
          status = res.status;
          return res;
        },
        { retries: 0 },
      );
    } catch (e) {
      if (status === 403 || status === 429) {
        const segundos = Math.min(3600, Math.max(LIMITES.pausaAposBloqueioMin * 60, (e instanceof DjenError && e.retryAfterSec) || 0));
        await pausar(Math.ceil(segundos));
        throw new FalhaConsulta(falha("FONTE_BLOQUEOU", "A fonte oficial (Diário de Justiça Eletrônico Nacional) recusou a consulta. Paramos por alguns minutos; tente mais tarde.", Math.ceil(segundos)));
      }
      if (e instanceof DjenError) throw indisponivel();
      throw e;
    }
    lidos += r.rawCount;
    if (r.skipped) parcial = true;
    const antes = itens.size;
    for (const it of r.items) itens.set(it.id, it);
    const temMais = djenHasNext(r, lidos);
    const repetida = r.items.length > 0 && itens.size === antes;
    if (!temMais || repetida || pagina === paginas) {
      parcial ||= (temMais && (r.reportedTotal !== null || r.hasMore)) || (r.reportedTotal !== null && lidos < r.reportedTotal);
      break;
    }
  }
  return { itens: [...itens.values()], parcial };
}

/** Cache curto. Falha não é gravada; pedidos iguais ao mesmo tempo viram uma só consulta. */
export async function comCache<T>(chave: string, minutos: number, agora: Date, buscar: () => Promise<T>): Promise<T> {
  const r = await sql<{ payload: T }>("SELECT payload FROM audience_busca_cache WHERE key=$1 AND expires_at>$2::timestamptz", chave, agora.toISOString());
  if (r[0]) return r[0].payload;
  const andando = emAndamento.get(chave);
  if (andando) return andando as Promise<T>;
  const nova = (async () => {
    const dados = await buscar();
    await sql("DELETE FROM audience_busca_cache WHERE key<>'pausa' AND expires_at<=$1::timestamptz", agora.toISOString());
    await sql(
      "INSERT INTO audience_busca_cache(key,payload,fetched_at,expires_at) VALUES($1,$2::jsonb,$3::timestamptz,$3::timestamptz+($4::int * interval '1 minute')) ON CONFLICT(key) DO UPDATE SET payload=EXCLUDED.payload,fetched_at=EXCLUDED.fetched_at,expires_at=EXCLUDED.expires_at",
      chave,
      JSON.stringify(dados),
      agora.toISOString(),
      minutos,
    );
    return dados;
  })();
  emAndamento.set(chave, nova);
  try {
    return await nova;
  } finally {
    emAndamento.delete(chave);
  }
}
