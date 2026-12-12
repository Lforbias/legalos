"use client";

import { Mic, Pause, Play } from "lucide-react";
import * as React from "react";
import { fmtClock } from "./voice-recorder";

const BARS = 42;
const SPEEDS = [1, 1.5, 2] as const;

/** Só um áudio toca por vez, como no WhatsApp. */
let playing: HTMLAudioElement | null = null;

/** Ondas de reserva (estáveis por mensagem) enquanto o áudio real não é lido. */
function seededBars(seed: string): number[] {
  let h = 2166136261;
  for (const ch of seed) h = Math.imul(h ^ ch.charCodeAt(0), 16777619);
  return Array.from({ length: BARS }, () => {
    h = Math.imul(h ^ (h >>> 13), 1274126177);
    return 0.18 + ((h >>> 0) % 1000) / 1000 * 0.45;
  });
}

/** Volume de cada faixa do áudio (0–1), normalizado pelo pico. */
export function peaksOf(channel: Float32Array, bars = BARS): number[] {
  const step = Math.max(1, Math.floor(channel.length / bars));
  const out: number[] = [];
  for (let b = 0; b < bars; b++) {
    let sum = 0;
    const start = b * step;
    const end = Math.min(channel.length, start + step);
    for (let i = start; i < end; i++) sum += channel[i]! * channel[i]!;
    out.push(end > start ? Math.sqrt(sum / (end - start)) : 0);
  }
  const max = Math.max(...out, 1e-6);
  return out.map((v) => Math.max(0.08, v / max));
}

const cache = new Map<string, { url: string; peaks: number[] | null; duration: number | null }>();

/** Mensagem de voz no estilo do WhatsApp: tocar/pausar, ondas com progresso, arrastar para avançar e velocidade 1×/1,5×/2×. */
export function AudioPlayer({ id, src, mine, avatar, footer }: { id: string; src: string; mine: boolean; avatar?: React.ReactNode; footer?: React.ReactNode }) {
  const audioRef = React.useRef<HTMLAudioElement>(null);
  const rootRef = React.useRef<HTMLDivElement>(null);
  const [url, setUrl] = React.useState<string | null>(cache.get(id)?.url ?? null);
  const [peaks, setPeaks] = React.useState<number[] | null>(cache.get(id)?.peaks ?? null);
  const [duration, setDuration] = React.useState<number | null>(cache.get(id)?.duration ?? null);
  const [time, setTime] = React.useState(0);
  const [isPlaying, setPlaying] = React.useState(false);
  const [started, setStarted] = React.useState(false);
  const [speed, setSpeed] = React.useState<(typeof SPEEDS)[number]>(1);
  const [failed, setFailed] = React.useState(false);
  const fallback = React.useMemo(() => seededBars(id), [id]);
  const loading = React.useRef<Promise<string | null> | null>(null);

  const load = React.useCallback(() => {
    if (cache.get(id)?.url) return Promise.resolve(cache.get(id)!.url);
    loading.current ??= (async () => {
      try {
        const res = await fetch(src);
        if (!res.ok) throw new Error(String(res.status));
        const blob = await res.blob();
        const u = URL.createObjectURL(blob);
        const entry = { url: u, peaks: null as number[] | null, duration: null as number | null };
        cache.set(id, entry);
        setUrl(u);
        try {
          const AC = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
          if (AC) {
            const ac = new AC();
            const decoded = await ac.decodeAudioData(await blob.arrayBuffer());
            void ac.close().catch(() => undefined);
            entry.peaks = peaksOf(decoded.getChannelData(0));
            entry.duration = decoded.duration;
            setPeaks(entry.peaks);
            setDuration((d) => d ?? decoded.duration);
          }
        } catch {
          /* formato que o navegador não decodifica: fica a onda de reserva */
        }
        return u;
      } catch {
        setFailed(true);
        loading.current = null;
        return null;
      }
    })();
    return loading.current;
  }, [id, src]);

  // Carrega quando a mensagem aparece na tela (áudios de voz são pequenos).
  React.useEffect(() => {
    if (url || failed) return;
    const el = rootRef.current;
    if (!el || typeof IntersectionObserver === "undefined") return;
    const io = new IntersectionObserver((entries) => {
      if (entries.some((e) => e.isIntersecting)) {
        io.disconnect();
        void load();
      }
    }, { rootMargin: "200px" });
    io.observe(el);
    return () => io.disconnect();
  }, [url, failed, load]);

  React.useEffect(() => () => {
    if (playing === audioRef.current) playing = null;
  }, []);

  async function toggle() {
    const a = audioRef.current;
    if (!a) return;
    if (!a.paused) {
      a.pause();
      return;
    }
    if (!a.src) {
      const u = await load();
      if (!u) return;
      a.src = u;
    }
    if (playing && playing !== a) playing.pause();
    playing = a;
    a.playbackRate = speed;
    setStarted(true);
    await a.play().catch(() => setFailed(true));
  }

  function seek(fraction: number) {
    const a = audioRef.current;
    const d = duration ?? a?.duration;
    if (!a || !d || !Number.isFinite(d)) return;
    a.currentTime = Math.min(d, Math.max(0, fraction * d));
    setTime(a.currentTime);
    setStarted(true);
  }

  function cycleSpeed() {
    const next = SPEEDS[(SPEEDS.indexOf(speed) + 1) % SPEEDS.length]!;
    setSpeed(next);
    if (audioRef.current) audioRef.current.playbackRate = next;
  }

  const total = duration && Number.isFinite(duration) ? duration : 0;
  const progress = total ? Math.min(1, time / total) : 0;
  const bars = peaks ?? fallback;
  const played = mine ? "bg-[var(--wa-wave-played-out)]" : "bg-[var(--wa-wave-played)]";
  const rest = "bg-[var(--wa-wave)]";

  return (
    <div ref={rootRef} className="w-[300px] max-w-full" data-testid="wa-audio">
      <div className="flex items-center gap-2.5 py-1 pl-1">
        {!mine ? <AvatarSlot avatar={avatar} started={started} speed={speed} onSpeed={cycleSpeed} /> : null}
        <button type="button" onClick={() => void toggle()} disabled={failed} className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full text-[var(--wa-play)] hover:opacity-80 disabled:opacity-40" aria-label={isPlaying ? "Pausar áudio" : "Tocar áudio"} title={failed ? "Áudio indisponível" : undefined}>
          {isPlaying ? <Pause className="h-7 w-7 fill-current" aria-hidden /> : <Play className="h-7 w-7 fill-current" aria-hidden />}
        </button>
        <div className="min-w-0 flex-1">
          <div className="relative flex h-7 items-center">
            <div className="flex h-full w-full items-center justify-between" aria-hidden>
              {bars.map((v, i) => (
                <span key={i} className={`w-[3px] rounded-full ${(i + 0.5) / bars.length <= progress ? played : rest}`} style={{ height: `${Math.round(Math.max(3, v * 26))}px` }} />
              ))}
            </div>
            <span aria-hidden className={`pointer-events-none absolute top-1/2 h-3 w-3 -translate-x-1/2 -translate-y-1/2 rounded-full ${started || mine ? "bg-[var(--wa-play)]" : "bg-[var(--wa-wave-played)]"}`} style={{ left: `${progress * 100}%` }} />
            <input
              type="range"
              min={0}
              max={1000}
              value={Math.round(progress * 1000)}
              aria-label="Posição do áudio"
              aria-valuetext={`${fmtClock(time)} de ${fmtClock(total)}`}
              onChange={(e) => {
                void (async () => {
                  const a = audioRef.current;
                  if (a && !a.src) {
                    const u = await load();
                    if (u) a.src = u;
                  }
                  seek(Number(e.target.value) / 1000);
                })();
              }}
              className="absolute inset-0 h-full w-full cursor-pointer opacity-0"
            />
          </div>
          <div className="mt-0.5 text-[11px] tabular-nums text-[var(--wa-meta)]">{fmtClock(started ? time : total)}</div>
        </div>
        {mine ? <AvatarSlot avatar={avatar} started={started} speed={speed} onSpeed={cycleSpeed} mine /> : null}
      </div>
      {footer}
      <audio
        ref={audioRef}
        preload="none"
        src={url ?? undefined}
        onPlay={() => setPlaying(true)}
        onPause={() => setPlaying(false)}
        onEnded={() => {
          setPlaying(false);
          setTime(0);
          if (audioRef.current) audioRef.current.currentTime = 0;
        }}
        onTimeUpdate={(e) => setTime(e.currentTarget.currentTime)}
        onLoadedMetadata={(e) => {
          const d = e.currentTarget.duration;
          if (Number.isFinite(d) && d > 0) setDuration((x) => x ?? d);
        }}
        onError={() => {
          if (url) setFailed(true);
        }}
      />
    </div>
  );
}

function AvatarSlot({ avatar, started, speed, onSpeed, mine }: { avatar?: React.ReactNode; started: boolean; speed: number; onSpeed: () => void; mine?: boolean }) {
  if (started) {
    return (
      <button type="button" onClick={onSpeed} className="flex h-[30px] min-w-[44px] shrink-0 items-center justify-center rounded-full bg-black/25 px-2 text-[13px] font-semibold text-white hover:bg-black/35" aria-label={`Velocidade ${String(speed).replace(".", ",")}x — trocar`} title="Velocidade">
        {String(speed).replace(".", ",")}×
      </button>
    );
  }
  return (
    <span className="relative shrink-0">
      {avatar ?? <span className="flex h-[46px] w-[46px] items-center justify-center rounded-full bg-[var(--wa-chip)]" />}
      <Mic className={`absolute -bottom-0.5 h-4 w-4 drop-shadow ${mine ? "-left-1" : "-right-1"} text-[var(--wa-play)]`} aria-hidden />
    </span>
  );
}
