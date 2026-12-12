"use client";

import { Mic, Pause, SendHorizontal, Trash2 } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { webmOpusToOgg } from "@/lib/audio/webm-to-ogg";

/** WebM/Opus (Chrome, Edge) é reempacotado em Ogg/Opus, o formato da mensagem de voz do WhatsApp. */
const formats = [
  { mime: "audio/ogg;codecs=opus", kind: "ogg" },
  { mime: "audio/webm;codecs=opus", kind: "webm" },
  { mime: "audio/mp4;codecs=mp4a.40.2", kind: "m4a" },
  { mime: "audio/mp4", kind: "m4a" },
] as const;
const MAX_SECONDS = 15 * 60;
const BARS = 48;

export const fmtClock = (s: number) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, "0")}`;

type Rec = { stop: (send: boolean) => void; pause: () => void; resume: () => void };

/** Gravação de mensagem de voz. `voice` no envio indica Ogg/Opus (vai como mensagem de voz). */
export function VoiceRecorder({ disabled, onSend, onError, onRecordingChange }: {
  disabled: boolean;
  onSend: (file: File, voice: boolean) => void;
  onError: (message: string) => void;
  onRecordingChange?: (recording: boolean) => void;
}) {
  const [state, setStateRaw] = useState<"idle" | "requesting" | "recording" | "paused">("idle");
  const setState = (st: "idle" | "requesting" | "recording" | "paused") => {
    setStateRaw(st);
    onRecordingChange?.(st === "recording" || st === "paused");
  };
  const [seconds, setSeconds] = useState(0);
  const [levels, setLevels] = useState<number[]>([]);
  const mounted = useRef(false);
  const rec = useRef<Rec | null>(null);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      rec.current?.stop(false);
    };
  }, []);

  async function begin() {
    const format = typeof MediaRecorder === "undefined" ? undefined : formats.find(({ mime }) => MediaRecorder.isTypeSupported(mime));
    if (!format || !navigator.mediaDevices?.getUserMedia) {
      onError("A gravação não está disponível neste navegador. Você pode anexar um áudio.");
      return;
    }
    setState("requesting");
    let stream: MediaStream | undefined;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true } });
      const tracks = stream.getTracks();
      if (!mounted.current) {
        tracks.forEach((t) => t.stop());
        return;
      }
      const recorder = new MediaRecorder(stream, { mimeType: format.mime, audioBitsPerSecond: 32_000 });
      const chunks: Blob[] = [];
      let send = false;
      let elapsed = 0;
      let ticks = 0;
      let paused = false;

      // Ondas ao vivo: volume do microfone a cada 100 ms.
      const AC = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      const ac = AC ? new AC() : null;
      const analyser = ac?.createAnalyser();
      if (ac && analyser) {
        analyser.fftSize = 1024;
        ac.createMediaStreamSource(stream).connect(analyser);
      }
      const buf = new Uint8Array(analyser?.fftSize ?? 0);
      setSeconds(0);
      setLevels([]);
      const tick = window.setInterval(() => {
        if (paused) return;
        ticks++;
        elapsed = ticks / 10;
        setSeconds(Math.floor(elapsed));
        if (analyser) {
          analyser.getByteTimeDomainData(buf);
          let sum = 0;
          for (const v of buf) sum += ((v - 128) / 128) ** 2;
          const rms = Math.sqrt(sum / buf.length);
          setLevels((l) => [...l.slice(-(BARS - 1)), Math.min(1, rms * 4)]);
        }
        if (elapsed >= MAX_SECONDS) rec.current?.stop(true);
      }, 100);

      const cleanup = () => {
        window.clearInterval(tick);
        tracks.forEach((t) => t.stop());
        void ac?.close().catch(() => undefined);
        rec.current = null;
        if (mounted.current) setState("idle");
      };
      recorder.ondataavailable = (e) => {
        if (e.data.size) chunks.push(e.data);
      };
      recorder.onstop = async () => {
        cleanup();
        if (!send || !mounted.current || !chunks.length) return;
        if (elapsed < 0.8) {
          onError("Mensagem de voz curta demais.");
          return;
        }
        const blob = new Blob(chunks, { type: recorder.mimeType });
        try {
          if (format.kind === "webm") {
            const { ogg } = webmOpusToOgg(new Uint8Array(await blob.arrayBuffer()));
            onSend(new File([ogg as BlobPart], "mensagem-de-voz.ogg", { type: "audio/ogg" }), true);
          } else if (format.kind === "ogg") onSend(new File([blob], "mensagem-de-voz.ogg", { type: "audio/ogg" }), true);
          else onSend(new File([blob], "mensagem-de-voz.m4a", { type: "audio/mp4" }), false);
        } catch {
          onError("Não foi possível preparar a mensagem de voz. Tente gravar de novo.");
        }
      };
      recorder.onerror = () => {
        send = false;
        cleanup();
        if (mounted.current) onError("Não foi possível gravar o áudio.");
      };
      recorder.start(1000);
      rec.current = {
        stop: (shouldSend) => {
          send = shouldSend;
          if (recorder.state !== "inactive") recorder.stop();
          else cleanup();
        },
        pause: () => {
          if (recorder.state === "recording") {
            recorder.pause();
            paused = true;
            setState("paused");
          }
        },
        resume: () => {
          if (recorder.state === "paused") {
            recorder.resume();
            paused = false;
            setState("recording");
          }
        },
      };
      setState("recording");
    } catch {
      stream?.getTracks().forEach((t) => t.stop());
      if (mounted.current) {
        setState("idle");
        onError("Não foi possível iniciar a gravação. Confira a permissão do microfone no navegador.");
      }
    }
  }

  const iconBtn = "flex h-10 w-10 shrink-0 items-center justify-center rounded-full text-muted hover:bg-surface-3 disabled:opacity-50";
  if (state === "recording" || state === "paused") {
    const bars = [...new Array<number>(Math.max(0, BARS - levels.length)).fill(0), ...levels];
    return (
      <div className="flex min-w-0 flex-1 items-center justify-end gap-1" data-testid="wa-voice-recording">
        <button type="button" className={iconBtn} aria-label="Descartar gravação" title="Descartar" onClick={() => rec.current?.stop(false)}>
          <Trash2 className="h-5 w-5" aria-hidden />
        </button>
        <span className="flex items-center gap-2 px-1 text-[15px] tabular-nums text-fg" aria-live="off">
          <span className={`h-2.5 w-2.5 rounded-full bg-danger ${state === "recording" ? "animate-pulse" : "opacity-40"}`} aria-hidden />
          {fmtClock(seconds)}
        </span>
        <span className="flex h-8 min-w-0 max-w-[260px] flex-1 items-center justify-end gap-[2px] overflow-hidden" aria-hidden>
          {bars.map((v, i) => (
            <span key={i} className="w-[3px] shrink-0 rounded-full bg-[var(--wa-meta)]" style={{ height: `${Math.max(3, v * 28)}px` }} />
          ))}
        </span>
        {state === "recording" ? (
          <button type="button" className={`${iconBtn} text-danger`} aria-label="Pausar gravação" title="Pausar" onClick={() => rec.current?.pause()}>
            <Pause className="h-5 w-5" aria-hidden />
          </button>
        ) : (
          <button type="button" className={`${iconBtn} text-danger`} aria-label="Continuar gravação" title="Continuar gravando" onClick={() => rec.current?.resume()}>
            <Mic className="h-5 w-5" aria-hidden />
          </button>
        )}
        <button type="button" className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-primary text-primary-fg hover:bg-primary-hover disabled:opacity-50" aria-label="Enviar mensagem de voz" title="Enviar" disabled={disabled} onClick={() => rec.current?.stop(true)}>
          <SendHorizontal className="h-5 w-5" aria-hidden />
        </button>
        <span className="sr-only" role="status">{state === "paused" ? "Gravação pausada" : "Gravando mensagem de voz"}</span>
      </div>
    );
  }

  return (
    <button type="button" className={iconBtn} aria-label="Gravar mensagem de voz" title="Gravar mensagem de voz" disabled={disabled || state === "requesting"} onClick={() => void begin()} data-testid="wa-voice-start">
      <Mic className="h-6 w-6" aria-hidden />
    </button>
  );
}
