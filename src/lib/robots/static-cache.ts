import type { Route } from "playwright-core";

/**
 * Guarda na memória do worker os arquivos fixos (scripts e folhas de estilo) baixados pelo proxy.
 * Pelo proxy lento cada arquivo leva dezenas de segundos (medido: tela de login do TRT2 em 80 s, quase tudo em
 * CSS/JS). Esses arquivos são os mesmos a cada login, então da segunda vez saem daqui e só a página e os dados
 * passam pelo proxy. Nada de dados de processo é guardado: só `script` e `stylesheet`, só GET com resposta 200.
 */
type Entry = { status: number; headers: Record<string, string>; body: Buffer; expiresAt: number };

const MAX_ENTRY_BYTES = 8 * 1024 * 1024;
const MAX_TOTAL_BYTES = 150 * 1024 * 1024;
/** Depois disso o arquivo é buscado de novo (o tribunal pode publicar uma versão nova no mesmo endereço). */
export const STATIC_CACHE_TTL_MS = 6 * 3_600_000;
const CACHEABLE = new Set(["script", "stylesheet"]);
// O corpo já chega decodificado; repassar estes cabeçalhos faria o navegador decodificar de novo.
const DROP_HEADERS = new Set(["content-encoding", "content-length", "transfer-encoding", "set-cookie", "connection"]);

const store = new Map<string, Entry>();
let totalBytes = 0;

/** Mesma URL sem o `;jsessionid=...` que o PJe cola nos endereços (muda a cada login). */
export function staticCacheKey(url: string): string {
  return url.replace(/;jsessionid=[^?#]*/i, "");
}

export function cacheableHeaders(headers: Record<string, string>): Record<string, string> {
  return Object.fromEntries(Object.entries(headers).filter(([k]) => !DROP_HEADERS.has(k.toLowerCase())));
}

export function isCacheable(method: string, resourceType: string): boolean {
  return method === "GET" && CACHEABLE.has(resourceType);
}

/** Só guarda o que é mesmo script ou estilo: página de erro ou de bloqueio com status 200 não entra. */
export function hasExpectedContentType(resourceType: string, headers: Record<string, string>): boolean {
  const type = Object.entries(headers).find(([k]) => k.toLowerCase() === "content-type")?.[1] ?? "";
  return resourceType === "stylesheet" ? /text\/css/i.test(type) : /javascript|ecmascript/i.test(type);
}

export function staticCacheStats() {
  return { entries: store.size, bytes: totalBytes };
}

export function clearStaticCache() {
  store.clear();
  totalBytes = 0;
}

/** Atende a requisição pela memória quando possível; senão busca (pelo mesmo proxy do contexto) e guarda. */
export async function serveFromStaticCache(route: Route): Promise<void> {
  try {
    const req = route.request();
    const key = staticCacheKey(req.url());
    const hit = store.get(key);
    if (hit && hit.expiresAt > Date.now()) return await route.fulfill({ status: hit.status, headers: hit.headers, body: hit.body });
    if (hit) {
      store.delete(key);
      totalBytes -= hit.body.length;
    }
    const res = await route.fetch();
    const body = await res.body();
    const headers = cacheableHeaders(res.headers());
    if (res.status() === 200 && hasExpectedContentType(req.resourceType(), headers) && body.length <= MAX_ENTRY_BYTES && totalBytes + body.length <= MAX_TOTAL_BYTES && !store.has(key)) {
      store.set(key, { status: 200, headers, body, expiresAt: Date.now() + STATIC_CACHE_TTL_MS });
      totalBytes += body.length;
    }
    return await route.fulfill({ status: res.status(), headers, body });
  } catch {
    // Rede caiu ou a página fechou no meio: deixa o navegador tentar sozinho, sem derrubar o worker.
    await route.continue().catch(() => undefined);
  }
}
