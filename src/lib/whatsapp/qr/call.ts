import { Readable } from "node:stream";
import type { CallManager } from "baileys-voip";
import { logger } from "@/lib/logging/logger";
import type { CallHandle } from "./types";

const RING_MS = 45_000, NO_SPEECH_MS = 10_000, END_SILENCE_MS = 1_500, MAX_TURN_MS = 25_000;
const LOUD = 0.012; // volume médio (0 a 1) a partir do qual um pedaço conta como fala
const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));

function level(chunk: Buffer) {
  let sum = 0;
  const n = chunk.length >> 1;
  for (let i = 0; i < n; i++) sum += (chunk.readInt16LE(i * 2) / 32768) ** 2;
  return n ? Math.sqrt(sum / n) : 0;
}

/** Toca no contato e, atendido, devolve o controle da ligação. `null`: não atenderam. O áudio não é gravado em disco. */
export async function placeCall(V: typeof import("baileys-voip"), manager: CallManager, jid: string): Promise<CallHandle | null> {
  const call = await manager.place(jid);
  call.on("error", (e: Error) => logger.warn("whatsapp.qr_call_error", { error: e.message }));
  let ended = false;
  const hangup = async () => {
    ended = true;
    await call.hangup().catch(() => undefined);
  };
  try {
    await V.entersState(call, V.CallStatus.Active, RING_MS);
  } catch {
    await hangup();
    return null;
  }
  V.entersState(call, V.CallStatus.Ended, 15 * 60_000).then(() => { ended = true; }, () => undefined);
  await pause(1200); // quem atende leva um instante para levar o telefone ao ouvido
  const player = V.createAudioPlayer();
  call.subscribe(player);

  return {
    ended: () => ended,
    hangup,
    async say(pcm) {
      if (ended) return;
      player.play(V.createAudioResource(Readable.from([pcm]), { inputType: V.StreamType.Raw }));
      const limit = pcm.length / 32 + 15_000;
      await V.entersState(player, V.AudioPlayerStatus.Playing, 3_000).catch(() => undefined);
      await Promise.race([V.entersState(player, V.AudioPlayerStatus.Idle, limit), V.entersState(call, V.CallStatus.Ended, limit)]).catch(() => undefined);
    },
    /** Uma fala da pessoa: termina depois de uma pausa. Vazio se ela não disser nada. */
    async listen() {
      if (ended) return Buffer.alloc(0);
      const stream = call.receiver.subscribe();
      const chunks: Buffer[] = [];
      const start = Date.now();
      let spoke = 0, loudAt = 0;
      stream.on("data", (chunk: Buffer) => {
        chunks.push(chunk);
        if (level(chunk) >= LOUD) {
          loudAt = Date.now();
          spoke += chunk.length / 32;
        }
      });
      try {
        while (!ended) {
          await pause(100);
          const now = Date.now();
          if (spoke >= 200 && now - loudAt >= END_SILENCE_MS) break;
          if (spoke < 200 && now - start >= NO_SPEECH_MS) break;
          if (now - start >= MAX_TURN_MS) break;
        }
      } finally {
        stream.destroy();
      }
      return spoke >= 200 ? Buffer.concat(chunks) : Buffer.alloc(0);
    },
  };
}
