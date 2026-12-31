/** Guarda o que os fornecedores de IA informam sobre o limite de uso (cabeçalhos das respostas). Só números; nunca conteúdo. */
export type Quota = { kind: "pedidos" | "tokens"; limit: number; remaining: number };

export function readQuota(headers: Headers): Quota[] {
  const num = (name: string) => {
    const v = headers.get(name);
    return v !== null && /^\d+$/.test(v) ? Number(v) : null;
  };
  return (
    [
      ["pedidos", num("anthropic-ratelimit-requests-limit") ?? num("x-ratelimit-limit-requests"), num("anthropic-ratelimit-requests-remaining") ?? num("x-ratelimit-remaining-requests")],
      ["tokens", num("anthropic-ratelimit-tokens-limit") ?? num("x-ratelimit-limit-tokens"), num("anthropic-ratelimit-tokens-remaining") ?? num("x-ratelimit-remaining-tokens")],
    ] as const
  ).flatMap(([kind, limit, remaining]) => (limit && remaining !== null ? [{ kind, limit, remaining }] : []));
}

const lastSaved = new Map<string, number>();
/** Nunca atrapalha a chamada: grava no máximo uma vez por minuto e ignora qualquer falha. */
export function recordQuota(provider: string, res: Pick<Response, "headers" | "status">): void {
  try {
    const items = readQuota(res.headers);
    const limited = res.status === 429;
    if (!items.length && !limited) return;
    if (!limited && Date.now() - (lastSaved.get(provider) ?? 0) < 60_000) return;
    lastSaved.set(provider, Date.now());
    const value = JSON.stringify({ at: new Date().toISOString(), limited, items });
    void import("@/lib/db/client")
      .then(({ db }) => db.adminSetting.upsert({ where: { key: `quota:${provider}` }, create: { key: `quota:${provider}`, value }, update: { value } }))
      .catch(() => undefined);
  } catch {
    /* sem a informação */
  }
}
