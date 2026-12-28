import type { QrSession } from "./types";

/** Sessões de QR-Code vivas NESTE processo (um app só deve rodar por vez, senão o WhatsApp derruba uma das conexões). */
type Live = { session: QrSession | null; stopped: boolean; attempts: number; timer: ReturnType<typeof setTimeout> | null; chain: Promise<unknown>; events: Promise<unknown>; history: Promise<unknown>; lastSendAt: number;
  /** Fila de download de arquivos (não segura a gravação das mensagens). */
  media: Promise<unknown>;
  /** Retoma a fila de histórico e os arquivos que falharam. */
  workTimer: ReturnType<typeof setInterval> | null;
  /** O envio que está acontecendo agora (só ele pode ter eco antes de o id ser conhecido). Nunca rejeita. */
  inflight: Promise<unknown>;
  /** Avança a marca "sincronizado até" enquanto a conexão segue de pé. */
  syncTimer: ReturnType<typeof setInterval> | null;
  /** Ids que ESTE processo enviou: quando voltam como evento são eco, não resposta digitada no celular. */
  sentIds: Set<string>;
  /** Hora da mensagem mais recente já conhecida quando a sessão (re)conectou: o que vier depois disso é novo. */
  since: Date | null };
const g = globalThis as unknown as { __waQrLive?: Map<string, Live> };
export const liveSessions: Map<string, Live> = (g.__waQrLive ??= new Map<string, Live>());

const gapMs = () => Math.max(0, Number(process.env.WHATSAPP_QR_MIN_GAP_MS ?? 1500));

/** Envios de um número saem em fila, com intervalo mínimo entre eles (reduz o risco de bloqueio por comportamento de robô). */
export function enqueueSend(accountId: string, fn: (s: QrSession) => Promise<string>, sent?: (id: string) => Promise<unknown>): Promise<string> {
  const live = liveSessions.get(accountId);
  if (!live?.session) return Promise.reject(new Error("O WhatsApp não está conectado. Leia o QR-Code em Atendimento → Configurações."));
  const run = async () => {
    const wait = live.lastSendAt + gapMs() - Date.now();
    if (wait > 0) await new Promise((r) => setTimeout(r, wait));
    const s = live.session;
    if (!s) throw new Error("O WhatsApp não está conectado. Leia o QR-Code em Atendimento → Configurações.");
    let done!: () => void;
    live.inflight = new Promise<void>((r) => (done = r));
    try {
      const id = await fn(s);
      live.sentIds.add(id);
      if (live.sentIds.size > 5000) live.sentIds.delete(live.sentIds.values().next().value!);
      await sent?.(id);
      return id;
    } finally {
      done();
      live.lastSendAt = Date.now();
    }
  };
  const p = live.chain.then(run, run);
  live.chain = p.catch(() => undefined);
  return p;
}
