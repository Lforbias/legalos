"use client";

import type { Human, Config } from "@vladmandic/human";
import { similarityToScore } from "@/lib/signatures/face";

/**
 * Leitura de rosto no navegador (biblioteca @vladmandic/human + modelos em /face-models, servidos pelo próprio LegalOS).
 * Nada daqui vai para serviço externo: a imagem fica no aparelho e só a selfie final e o relatório seguem para o nosso servidor.
 */

export const FACE_MODEL_PATH = "/face-models/";

const config: Partial<Config> = {
  modelBasePath: FACE_MODEL_PATH,
  backend: "webgl",
  debug: false,
  async: true,
  warmup: "none",
  cacheSensitivity: 0,
  filter: { enabled: true, equalization: false },
  face: {
    enabled: true,
    detector: { rotation: false, maxDetected: 3, minConfidence: 0.4 },
    mesh: { enabled: true },
    iris: { enabled: true },
    description: { enabled: true },
    antispoof: { enabled: true },
    liveness: { enabled: true },
    emotion: { enabled: false },
    attention: { enabled: false },
  },
  body: { enabled: false },
  hand: { enabled: false },
  object: { enabled: false },
  segmentation: { enabled: false },
  gesture: { enabled: true },
};

let loading: Promise<Human> | null = null;

/** Carrega a biblioteca e os modelos uma vez só. Falha (sem WebGL, sem rede para o próprio servidor) rejeita: o chamador cai no envio de foto da galeria. */
export function loadFaceEngine(): Promise<Human> {
  loading ??= (async () => {
    // Pacote de navegador pelo caminho do arquivo: o ponto de entrada do pacote resolve para o build de Node (tfjs-node) e o mapa "exports" dele não expõe o de navegador.
    const mod = await import("../../../node_modules/@vladmandic/human/dist/human.esm.js");
    const HumanCtor = (mod as unknown as { Human?: typeof Human; default?: typeof Human }).Human ?? (mod as unknown as { default: typeof Human }).default;
    const human = new HumanCtor(config);
    await human.load();
    return human;
  })().catch((e) => { loading = null; throw e; });
  return loading;
}

export const toDegrees = (rad: number | undefined): number => ((rad ?? 0) * 180) / Math.PI;

type Source = HTMLCanvasElement | HTMLVideoElement;

/** Brilho médio (0–255) de um quadro, medido numa miniatura. */
export function measureBrightness(src: HTMLVideoElement, scratch: HTMLCanvasElement): number {
  scratch.width = 48; scratch.height = 36;
  const ctx = scratch.getContext("2d", { willReadFrequently: true });
  if (!ctx) return 128;
  ctx.drawImage(src, 0, 0, 48, 36);
  const d = ctx.getImageData(0, 0, 48, 36).data;
  let sum = 0;
  for (let i = 0; i < d.length; i += 4) sum += 0.299 * d[i]! + 0.587 * d[i + 1]! + 0.114 * d[i + 2]!;
  return sum / (d.length / 4);
}

export const frameToCanvas = (src: Source, maxSide = 1280): HTMLCanvasElement => {
  const w = src instanceof HTMLVideoElement ? src.videoWidth : src.width;
  const h = src instanceof HTMLVideoElement ? src.videoHeight : src.height;
  const k = Math.min(1, maxSide / Math.max(w, h));
  const c = document.createElement("canvas");
  c.width = Math.round(w * k); c.height = Math.round(h * k);
  c.getContext("2d")?.drawImage(src, 0, 0, c.width, c.height);
  return c;
};

export const canvasToJpeg = (c: HTMLCanvasElement, q = 0.9): Promise<Blob | null> => new Promise((resolve) => c.toBlob(resolve, "image/jpeg", q));

/** Descritor do maior rosto de uma imagem. Documentos têm o retrato pequeno: tenta a imagem inteira e depois recortes. */
export async function documentEmbedding(human: Human, file: File): Promise<number[] | null> {
  const bmp = await createImageBitmap(file);
  const k = Math.min(1, 1800 / Math.max(bmp.width, bmp.height));
  const full = document.createElement("canvas");
  full.width = Math.round(bmp.width * k); full.height = Math.round(bmp.height * k);
  full.getContext("2d")?.drawImage(bmp, 0, 0, full.width, full.height);
  const crops: [number, number, number, number][] = [[0, 0, 1, 1], [0, 0, 0.6, 0.6], [0.4, 0, 0.6, 0.6], [0, 0.4, 0.6, 0.6], [0.4, 0.4, 0.6, 0.6]];
  let best: { score: number; embedding: number[] } | null = null;
  for (const [cx, cy, cw, ch] of crops) {
    const c = document.createElement("canvas");
    c.width = Math.round(full.width * cw); c.height = Math.round(full.height * ch);
    c.getContext("2d")?.drawImage(full, full.width * cx, full.height * cy, c.width, c.height, 0, 0, c.width, c.height);
    const r = await human.detect(c);
    for (const f of r.face) {
      if (!f.embedding || f.embedding.length === 0) continue;
      const score = (f.faceScore ?? f.boxScore ?? 0) * Math.sqrt(f.box[2] * f.box[3]);
      if (!best || score > best.score) best = { score, embedding: f.embedding };
    }
    if (best && cw === 1) break;
  }
  return best?.embedding ?? null;
}

/** Semelhança 0–100 entre dois descritores. */
export const compareEmbeddings = (human: Human, a: number[], b: number[]): number => similarityToScore(human.match.similarity(a, b));
