import { z } from "zod";

/**
 * Selfie guiada com prova de vida e comparação com a foto do documento: regras puras (sem câmera, sem rede, sem banco).
 * A leitura do rosto roda no navegador do signatário (biblioteca e modelos servidos pelo próprio LegalOS): nenhuma imagem vai para serviço externo.
 * O resultado é um INDÍCIO calculado no aparelho de quem assina: ajuda quem confere no escritório, não decide e não vale como perícia.
 */

export const FACE_ENGINE = "human-3.3.6";
export const FACE_CHALLENGES = ["BLINK", "TURN"] as const;
export type FaceChallenge = (typeof FACE_CHALLENGES)[number];
export const FACE_CHALLENGE_LABEL: Record<FaceChallenge, string> = { BLINK: "Pisque os olhos", TURN: "Vire o rosto devagar para um dos lados" };

/** PASSED = fez os dois movimentos e o rosto parece real; WEAK = fez os movimentos mas a leitura de rosto real veio baixa; SKIPPED = não usou a câmera guiada. */
export const FACE_LIVENESS = ["PASSED", "WEAK", "SKIPPED"] as const;
export type FaceLiveness = (typeof FACE_LIVENESS)[number];
export const FACE_LIVENESS_LABEL: Record<FaceLiveness, string> = {
  PASSED: "Prova de vida feita (piscar e virar o rosto)", WEAK: "Fez os movimentos, mas a leitura de rosto real veio baixa", SKIPPED: "Sem câmera guiada (foto enviada da galeria ou sem prova de vida)",
};

/** Faixas da comparação rosto da selfie × rosto do documento (0–100). Valores iniciais: precisam ser calibrados com casos reais do escritório. */
export const FACE_MATCH_HIGH = 70;
export const FACE_MATCH_LOW = 50;
export type FaceMatchBand = "LIKELY" | "UNCERTAIN" | "UNLIKELY" | "UNAVAILABLE";
export const FACE_BAND_LABEL: Record<FaceMatchBand, string> = {
  LIKELY: "Parecem a mesma pessoa", UNCERTAIN: "Semelhança incerta: olhe com atenção", UNLIKELY: "Parecem pessoas diferentes: olhe com atenção", UNAVAILABLE: "Não foi possível comparar (rosto do documento não encontrado)",
};
export function faceMatchBand(score: number | null | undefined): FaceMatchBand {
  if (score == null) return "UNAVAILABLE";
  return score >= FACE_MATCH_HIGH ? "LIKELY" : score >= FACE_MATCH_LOW ? "UNCERTAIN" : "UNLIKELY";
}

/** Relatório que o navegador envia junto com a selfie. Validado: o servidor nunca confia em formato e só guarda como indício. */
export const faceReportSchema = z.object({
  engine: z.string().max(40),
  liveness: z.enum(FACE_LIVENESS),
  challenges: z.array(z.enum(FACE_CHALLENGES)).max(2),
  /** Pontuações passivas do modelo (0–100): rosto real (antifraude) e prova de vida passiva. */
  realScore: z.number().int().min(0).max(100).nullable(),
  liveScore: z.number().int().min(0).max(100).nullable(),
  /** Semelhança do rosto da selfie com o do documento (0–100). null = não deu para comparar. */
  matchScore: z.number().int().min(0).max(100).nullable(),
});
export type FaceReport = z.infer<typeof faceReportSchema>;

/** Lê o campo `face` do formulário (JSON). Inválido ou ausente = null (a selfie segue como envio sem prova de vida). */
export function parseFaceReport(raw: unknown): FaceReport | null {
  if (typeof raw !== "string" || raw.length === 0 || raw.length > 2000) return null;
  try {
    const r = faceReportSchema.safeParse(JSON.parse(raw));
    return r.success ? r.data : null;
  } catch { return null; }
}

/** Similaridade (0–1) do Human para nota inteira de 0 a 100. */
export const similarityToScore = (similarity: number): number => (Number.isFinite(similarity) ? Math.min(100, Math.max(0, Math.round(similarity * 100))) : 0);

/** Sorteia a ordem dos dois movimentos (dificulta uma gravação pronta). `random` injetável para teste. */
export function pickChallenges(random: () => number = Math.random): FaceChallenge[] {
  return random() < 0.5 ? ["BLINK", "TURN"] : ["TURN", "BLINK"];
}

/** Veredito da prova de vida: todos os movimentos pedidos feitos + rosto real. */
export function livenessVerdict(input: { requested: readonly FaceChallenge[]; done: readonly FaceChallenge[]; realScore: number | null; liveScore: number | null }): FaceLiveness {
  if (input.requested.length === 0 || !input.requested.every((c) => input.done.includes(c))) return "SKIPPED";
  const passive = [input.realScore, input.liveScore].filter((v): v is number => v != null);
  return passive.length > 0 && Math.min(...passive) < 40 ? "WEAK" : "PASSED";
}

export type FrameReading = {
  /** Caixa do rosto em pixels do quadro: x, y, largura, altura. null = nenhum rosto. */
  box: [number, number, number, number] | null;
  faces: number;
  frameWidth: number;
  frameHeight: number;
  /** Brilho médio do quadro (0–255). */
  brightness: number;
  /** Ângulos da cabeça em graus. */
  yaw: number;
  pitch: number;
};

export type FrameGuidance = { ok: boolean; message: string };

/** Orientação ao vivo: um rosto só, centralizado, do tamanho certo, com luz e de frente. */
export function frameGuidance(r: FrameReading): FrameGuidance {
  if (!r.box || r.faces === 0) return { ok: false, message: "Não encontrei seu rosto. Fique de frente para a câmera." };
  if (r.faces > 1) return { ok: false, message: "Apareceu mais de um rosto. Fique sozinho na imagem." };
  if (r.brightness < 60) return { ok: false, message: "Está escuro. Vá para um lugar com mais luz." };
  if (r.brightness > 225) return { ok: false, message: "Luz forte demais. Evite ficar contra a janela." };
  const [x, y, w, h] = r.box;
  const ratio = Math.max(w / r.frameWidth, h / r.frameHeight);
  if (ratio < 0.28) return { ok: false, message: "Aproxime o rosto da câmera." };
  if (ratio > 0.8) return { ok: false, message: "Afaste um pouco o rosto da câmera." };
  const cx = (x + w / 2) / r.frameWidth;
  const cy = (y + h / 2) / r.frameHeight;
  if (Math.abs(cx - 0.5) > 0.18 || Math.abs(cy - 0.5) > 0.2) return { ok: false, message: "Centralize o rosto no oval." };
  if (Math.abs(r.yaw) > 20 || Math.abs(r.pitch) > 20) return { ok: false, message: "Olhe de frente para a câmera." };
  return { ok: true, message: "Rosto bem enquadrado. Segure assim." };
}

/** Pontua um quadro como candidato a selfie final: só conta se estiver bem enquadrado e de frente; maior rosto vence. */
export const frameScore = (r: FrameReading): number => (frameGuidance(r).ok && r.box ? r.box[2] * r.box[3] : 0);

/** Gestos do Human: piscar ou virar para qualquer lado contam. */
export function challengeDone(challenge: FaceChallenge, gestures: readonly string[]): boolean {
  const g = gestures.map((x) => x.toLowerCase());
  return challenge === "BLINK" ? g.some((x) => x.includes("blink")) : g.some((x) => x.includes("facing left") || x.includes("facing right"));
}
