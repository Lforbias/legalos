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
};

/** Traduz o resultado do login em estado do acesso + estado do trabalho. Função pura (testável). */
export function mapOutcome(outcome: LoginOutcome, attempts: number, portal = "PJe"): Mapped {
  if (outcome.ok) return { accessStatus: "CONNECTED", jobStatus: "DONE", message: `Conectado. O login no ${portal} funcionou.` };
  const { code, message, retryable } = outcome;
  if (retryable) {
    if (attempts < MAX_ATTEMPTS) return { accessStatus: "CONNECTING", jobStatus: "QUEUED", message: `${message} Nova tentativa automática em instantes.`, retry: true };
    return { accessStatus: "ERROR", jobStatus: "FAILED", message: `${message} Depois de ${MAX_ATTEMPTS} tentativas o sistema parou. Use "Testar de novo" mais tarde.` };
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
