import type { LoginOutcome } from "./login";

export const MAX_ATTEMPTS = 3;

export type Mapped = {
  accessStatus: "CONNECTED" | "NEEDS_ACTION" | "ERROR" | "CONNECTING";
  jobStatus: "DONE" | "FAILED" | "WAITING_PERSON" | "QUEUED";
  message: string;
  disable?: boolean;
  retry?: boolean;
  /** Espera antes da nova tentativa (padrão: `backoffMs`). */
  retryInMs?: number;
  /** Falha passageira (rede, tempo, tela de erro): conta a falha e o acesso continua na agenda. */
  transient?: boolean;
};

/** Espera crescente entre falhas seguidas do mesmo acesso: 2 min, 4 min, 30 min, 2 h e depois sempre 6 h. */
export const TRANSIENT_DELAYS_MIN = [2, 4, 30, 120, 360] as const;
export const transientDelayMs = (failureCount: number) => TRANSIENT_DELAYS_MIN[Math.min(TRANSIENT_DELAYS_MIN.length, Math.max(1, failureCount)) - 1]! * 60_000;

/** Traduz o resultado do login em estado do acesso + estado do trabalho. Função pura (testável). */
/** Espera antes da nova tentativa: toda repetição espera, mesmo a que não vem marcada como falha passageira. */
export function retryWaitMs(m: Pick<Mapped, "retry" | "transient" | "retryInMs">, failureCount: number, capMs = Infinity): number {
  if (!m.retry && !m.transient) return 0;
  return m.retryInMs ?? Math.min(capMs, transientDelayMs(failureCount));
}

export function mapOutcome(outcome: LoginOutcome, attempts: number, portal = "PJe", opts: { everConnected?: boolean } = {}): Mapped {
  if (outcome.ok) return { accessStatus: "CONNECTED", jobStatus: "DONE", message: `Conectado. O login no ${portal} funcionou.` };
  const { code, message, retryable } = outcome;
  if (retryable) {
    if (attempts < MAX_ATTEMPTS) return { accessStatus: "CONNECTING", jobStatus: "QUEUED", message: `${message} Nova tentativa automática em instantes.`, retry: true, transient: true };
    // Não sai da agenda: quem já entrou continua conectado; o agendador tenta de novo depois da espera.
    return { accessStatus: opts.everConnected ? "CONNECTED" : "ERROR", jobStatus: "FAILED", message: `${message} Depois de ${MAX_ATTEMPTS} tentativas, o robô espera um pouco mais e tenta de novo sozinho.`, transient: true };
  }
  if (code === "ACCOUNT_BLOCKED") return { accessStatus: "NEEDS_ACTION", jobStatus: "WAITING_PERSON", message, disable: true };
  if (code === "UNKNOWN_PAGE") return { accessStatus: "ERROR", jobStatus: "FAILED", message };
  return { accessStatus: "NEEDS_ACTION", jobStatus: "WAITING_PERSON", message };
}

/** Espera antes de repetir uma falha de rede/tempo: 2 min, 4 min, ... */
export const backoffMs = (attempts: number) => Math.min(30, 2 ** attempts) * 60_000;


/**
 * eproc (TJSP): o aviso "não foi possível validar o seu certificado" aparece também quando o validador do tribunal
 * oscila, com o MESMO certificado que entrou minutos antes. Se o acesso entrou com sucesso há pouco, o robô não para
 * de vez: tenta de novo em 15, 30, 60 e 120 min (≈ 4 h no total) e só então pede alguém.
 */
export const EPROC_CERT_RETRY_DELAYS_MIN = [15, 30, 60, 120] as const;
const EPROC_CERT_RECENT_LOGIN_MS = 3 * 86_400_000;

export function eprocCertificateRetry(opts: { attempts: number; lastLoginAt: Date | null; now: Date }): { retryInMs: number } | null {
  if (!opts.lastLoginAt || opts.now.getTime() - opts.lastLoginAt.getTime() > EPROC_CERT_RECENT_LOGIN_MS) return null;
  const delay = EPROC_CERT_RETRY_DELAYS_MIN[opts.attempts - 1];
  return delay === undefined ? null : { retryInMs: delay * 60_000 };
}
