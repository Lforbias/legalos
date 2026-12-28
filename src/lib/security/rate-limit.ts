/**
 * Limitador de taxa em memória (janela deslizante simples).
 * LIMITAÇÃO CONHECIDA: o estado é por processo. Com várias instâncias, substitua o `store`
 * por Redis/Upstash (a interface é a mesma). Registrado em docs/security.md.
 */
type Entry = { hits: number[] };

export class RateLimiter {
  private store = new Map<string, Entry>();
  constructor(
    private readonly limit: number,
    private readonly windowMs: number,
  ) {}

  /** Retorna `true` se a requisição pode prosseguir. */
  check(key: string, now = Date.now()): boolean {
    const entry = this.store.get(key) ?? { hits: [] };
    entry.hits = entry.hits.filter((t) => now - t < this.windowMs);
    if (entry.hits.length >= this.limit) {
      this.store.set(key, entry);
      return false;
    }
    entry.hits.push(now);
    this.store.set(key, entry);
    if (this.store.size > 10_000) this.prune(now);
    return true;
  }

  reset(key: string) {
    this.store.delete(key);
  }

  private prune(now: number) {
    for (const [k, v] of this.store) if (v.hits.every((t) => now - t >= this.windowMs)) this.store.delete(k);
  }
}

/**
 * Multiplicador opcional dos limites de autenticação (`RATE_LIMIT_MULTIPLIER`, padrão 1 = sem alteração).
 * Existe para os testes E2E, que criam muitas contas a partir do mesmo IP. Não use valores altos em produção.
 */
const mult = Math.max(1, Number.parseInt(process.env.RATE_LIMIT_MULTIPLIER ?? "1", 10) || 1);

export const limiters = {
  login: new RateLimiter(8 * mult, 15 * 60_000),
  register: new RateLimiter(5 * mult, 60 * 60_000),
  passwordReset: new RateLimiter(5 * mult, 60 * 60_000),
  mfa: new RateLimiter(20 * mult, 15 * 60_000),
  /** Consulta ao Diário por uma OAB digitada (por escritório e por pessoa). */
  oabPreview: new RateLimiter(6 * mult, 60 * 60_000),
  invitation: new RateLimiter(30 * mult, 60 * 60_000),
  giftCode: new RateLimiter(10 * mult, 15 * 60_000),
  apiKey: new RateLimiter(120 * mult, 60_000),
  apiAuthFail: new RateLimiter(30 * mult, 60_000),
  mcp: new RateLimiter(90 * mult, 60_000),
  oauth: new RateLimiter(30 * mult, 60_000),
  /** Cowork: envio de mensagens (antiabuso; por pessoa). */
  coworkMessage: new RateLimiter(40 * mult, 30_000),
  /** Cowork: conexões de tempo real abertas por pessoa (reconexões em laço). */
  coworkStream: new RateLimiter(30 * mult, 60_000),
  /** Landing de lançamento: registro de interesse por IP (o estande pode compartilhar a mesma rede). */
  launchInterest: new RateLimiter(20 * mult, 60 * 60_000),
  /** Botão "Reportar problema / sugerir melhoria": por pessoa e escritório. */
  feedbackReport: new RateLimiter(8 * mult, 60 * 60_000),
  /** Assinatura própria (páginas públicas): qualquer acesso por IP. */
  signaturePublic: new RateLimiter(120 * mult, 60_000),
  /** Assinatura própria: pedidos de código por link (antiabuso de envio de e-mail/WhatsApp). */
  signatureCode: new RateLimiter(8 * mult, 15 * 60_000),
  /** Assinatura própria: tentativas de assinar (código) por link e por IP. */
  signatureAttempt: new RateLimiter(15 * mult, 15 * 60_000),
  /** Assinatura própria: envio de documento e selfie (cada envio roda OCR), por link e por IP. */
  signatureIdentity: new RateLimiter(8 * mult, 15 * 60_000),
  /** Envio de certificado A1 para o selo: poucas tentativas por pessoa (senha errada não pode virar força bruta). */
  signatureSettings: new RateLimiter(10 * mult, 15 * 60_000),
  signatureIdentityIp: new RateLimiter(30 * mult, 15 * 60_000),
  /** Escritório abrindo imagens de identidade (por pessoa). */
  signatureIdentityView: new RateLimiter(120 * mult, 60_000),
};
