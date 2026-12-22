"use client";

import * as React from "react";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import {
  FACE_CHALLENGE_LABEL, FACE_ENGINE, challengeDone, frameGuidance, frameScore, livenessVerdict, pickChallenges, type FaceChallenge, type FaceReport, type FrameReading,
} from "@/lib/signatures/face";
import { canvasToJpeg, compareEmbeddings, documentEmbedding, frameToCanvas, loadFaceEngine, measureBrightness, toDegrees } from "./face-engine";

type Phase = "idle" | "loading" | "guiding" | "challenge" | "finishing" | "done" | "error";
const GOOD_FRAMES_TO_START = 6;
const CHALLENGE_SECONDS = 25;
const TICK_MS = 120;

export type FaceResult = { selfie: File; report: FaceReport };

/**
 * Selfie ao vivo: câmera, orientação de enquadramento, dois movimentos sorteados (piscar e virar o rosto) e comparação com a foto do documento.
 * Tudo roda neste aparelho. Se a câmera, o WebGL ou os modelos falharem, avisa e o envio de foto da galeria continua valendo.
 */
export function FaceCapture({ documentFile, onResult, onUnavailable }: { documentFile: File | null; onResult: (r: FaceResult | null) => void; onUnavailable: () => void }) {
  const [phase, setPhase] = React.useState<Phase>("idle");
  const [message, setMessage] = React.useState("");
  const [challenge, setChallenge] = React.useState<FaceChallenge | null>(null);
  const [doneList, setDoneList] = React.useState<FaceChallenge[]>([]);
  const [error, setError] = React.useState<string | null>(null);
  const [preview, setPreview] = React.useState<string | null>(null);
  const video = React.useRef<HTMLVideoElement>(null);
  const stop = React.useRef<() => void>(() => {});

  React.useEffect(() => () => stop.current(), []);
  React.useEffect(() => () => { if (preview) URL.revokeObjectURL(preview); }, [preview]);

  const start = async () => {
    setError(null); setPhase("loading"); setMessage("Preparando a câmera…"); setDoneList([]); setChallenge(null); onResult(null);
    if (!navigator.mediaDevices?.getUserMedia) { setPhase("error"); setError("Este aparelho ou navegador não deixa usar a câmera aqui."); onUnavailable(); return; }
    let cancelled = false;
    let stream: MediaStream | null = null;
    stop.current = () => { cancelled = true; stream?.getTracks().forEach((t) => t.stop()); };
    try {
      const media = await navigator.mediaDevices.getUserMedia({ video: { facingMode: "user", width: { ideal: 1280 }, height: { ideal: 720 } }, audio: false });
      stream = media;
      if (cancelled) { media.getTracks().forEach((t) => t.stop()); return; }
      const human = await loadFaceEngine();
      if (cancelled) return;
      const el = video.current;
      if (!el) return;
      el.srcObject = media;
      await el.play();

      const requested = pickChallenges();
      const done: FaceChallenge[] = [];
      const scratch = document.createElement("canvas");
      const docEmbedding = documentFile ? documentEmbedding(human, documentFile).catch(() => null) : Promise.resolve(null);
      let good = 0;
      let bestScore = 0;
      let bestFrame: HTMLCanvasElement | null = null;
      let current: FaceChallenge | null = null;
      let challengeStart = 0;
      const real: number[] = [];
      const live: number[] = [];
      setPhase("guiding");

      const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
      while (!cancelled) {
        const t0 = performance.now();
        const r = await human.detect(el);
        if (cancelled) break;
        const f = r.face[0];
        const reading: FrameReading = {
          box: f ? [f.box[0], f.box[1], f.box[2], f.box[3]] : null, faces: r.face.length, frameWidth: el.videoWidth, frameHeight: el.videoHeight,
          brightness: measureBrightness(el, scratch), yaw: toDegrees(f?.rotation?.angle.yaw), pitch: toDegrees(f?.rotation?.angle.pitch),
        };
        const g = frameGuidance(reading);
        const score = frameScore(reading);
        if (score > bestScore) { bestScore = score; bestFrame = frameToCanvas(el); }
        if (f?.real != null) real.push(f.real);
        if (f?.live != null) live.push(f.live);

        if (!current) {
          // Antes dos movimentos: precisa de alguns quadros seguidos bem enquadrados.
          good = g.ok ? good + 1 : 0;
          setMessage(g.message);
          if (good >= GOOD_FRAMES_TO_START) { current = requested[0]!; challengeStart = performance.now(); setChallenge(current); setPhase("challenge"); }
        } else {
          const gestures = r.gesture.map((x) => x.gesture as string);
          setMessage(`${FACE_CHALLENGE_LABEL[current]}${done.length > 0 ? " · falta só este" : ""}`);
          if (challengeDone(current, gestures)) {
            done.push(current); setDoneList([...done]);
            const next = requested.find((c) => !done.includes(c));
            if (!next) break;
            current = next; challengeStart = performance.now(); setChallenge(next);
          } else if (performance.now() - challengeStart > CHALLENGE_SECONDS * 1000) {
            throw new Error("timeout");
          }
        }
        const wait = TICK_MS - (performance.now() - t0);
        if (wait > 0) await sleep(wait);
      }
      if (cancelled) return;

      setPhase("finishing"); setMessage("Conferindo…");
      if (!bestFrame) throw new Error("sem quadro");
      const mean = (xs: number[]) => (xs.length ? Math.round((xs.reduce((a, b) => a + b, 0) / xs.length) * 100) : null);
      const realScore = mean(real);
      const liveScore = mean(live);
      let matchScore: number | null = null;
      const docEmb = await docEmbedding;
      if (docEmb) {
        const sr = await human.detect(bestFrame);
        const emb = sr.face[0]?.embedding;
        if (emb && emb.length > 0) matchScore = compareEmbeddings(human, emb, docEmb);
      }
      const blob = await canvasToJpeg(bestFrame, 0.9);
      if (!blob) throw new Error("sem imagem");
      const report: FaceReport = { engine: FACE_ENGINE, liveness: livenessVerdict({ requested, done, realScore, liveScore }), challenges: done, realScore, liveScore, matchScore };
      stream?.getTracks().forEach((t) => t.stop());
      setPreview(URL.createObjectURL(blob));
      setPhase("done");
      onResult({ selfie: new File([blob], "selfie.jpg", { type: "image/jpeg" }), report });
    } catch (e) {
      stream?.getTracks().forEach((t) => t.stop());
      const timeout = e instanceof Error && e.message === "timeout";
      const denied = e instanceof DOMException && (e.name === "NotAllowedError" || e.name === "NotFoundError");
      setPhase("error");
      setError(timeout ? "Não deu para confirmar os movimentos. Tente de novo com mais luz, ou envie uma foto da galeria." : denied ? "A câmera não foi liberada. Libere o acesso à câmera no navegador ou envie uma foto da galeria." : "Não foi possível usar a câmera guiada neste aparelho. Envie uma foto da galeria.");
      if (!timeout) onUnavailable();
    }
  };

  return (
    <div className="flex flex-col gap-2" data-testid="face-capture" data-phase={phase}>
      {error ? <Alert tone="error">{error}</Alert> : null}
      {phase === "done" && preview ? (
        <div className="flex items-center gap-3">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src={preview} alt="Sua selfie" className="h-24 w-24 rounded-lg object-cover" />
          <div className="text-sm"><strong>Selfie feita.</strong> <button type="button" className="text-muted underline" onClick={start}>Refazer</button></div>
        </div>
      ) : null}
      {phase === "idle" || phase === "error" ? (
        <div><Button type="button" variant="secondary" onClick={start} data-testid="face-start">{phase === "error" ? "Tentar a câmera de novo" : "Fazer selfie ao vivo"}</Button></div>
      ) : null}
      <div className={phase === "loading" || phase === "guiding" || phase === "challenge" || phase === "finishing" ? "flex flex-col items-center gap-2" : "hidden"}>
        <div className="relative w-full max-w-sm overflow-hidden rounded-2xl bg-black">
          <video ref={video} playsInline muted className="aspect-[4/3] w-full -scale-x-100 object-cover" data-testid="face-video" />
          <div className="pointer-events-none absolute inset-0 flex items-center justify-center">
            <div className={`h-[78%] w-[52%] rounded-[50%] border-4 ${phase === "challenge" ? "border-emerald-400" : "border-white/70"}`} />
          </div>
        </div>
        <p className="text-center text-sm font-medium" role="status" aria-live="polite" data-testid="face-message">{message}</p>
        {challenge ? <p className="text-xs text-muted" data-testid="face-steps">Movimentos feitos: {doneList.length} de 2</p> : null}
        <button type="button" className="text-xs text-muted underline" onClick={() => { stop.current(); setPhase("idle"); setMessage(""); }}>Cancelar</button>
      </div>
    </div>
  );
}
