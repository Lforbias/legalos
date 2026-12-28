/** Áudio da ligação (`qr/call.ts`) com a biblioteca de voz simulada e relógio falso. */
import { EventEmitter } from "node:events";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { placeCall } from "@/lib/whatsapp/qr/call";

/** 100 ms de PCM 16 kHz mono. */
const chunk = (amplitude: number) => {
  const b = Buffer.alloc(3200);
  for (let i = 0; i < 1600; i++) b.writeInt16LE(amplitude, i * 2);
  return b;
};
const LOUD = chunk(8000), QUIET = chunk(10);

function fakes(answer: boolean) {
  const stream = Object.assign(new EventEmitter(), { destroy: vi.fn() });
  const call = Object.assign(new EventEmitter(), { hangup: vi.fn(async () => undefined), subscribe: vi.fn(), receiver: { subscribe: () => stream } });
  const player = { play: vi.fn() };
  let endCall!: () => void;
  const ended = new Promise<void>((r) => (endCall = r));
  const V = {
    CallStatus: { Active: "active", Ended: "ended" },
    AudioPlayerStatus: { Playing: "playing", Idle: "idle" },
    StreamType: { Raw: "raw" },
    createAudioPlayer: () => player,
    createAudioResource: vi.fn(() => ({})),
    entersState: vi.fn((_t: unknown, status: string) => {
      if (status === "active") return answer ? Promise.resolve() : Promise.reject(new Error("tocou até o fim"));
      if (status === "ended") return ended;
      return Promise.resolve();
    }),
  };
  const manager = { place: vi.fn(async () => call) };
  const place = async () => {
    const p = placeCall(V as never, manager as never, "5571999998888@s.whatsapp.net");
    await vi.advanceTimersByTimeAsync(1200);
    return p;
  };
  return { stream, call, player, V, place, endCall };
}

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe("ligação: áudio", () => {
  it("não atendida: desliga e devolve null", async () => {
    const f = fakes(false);
    expect(await f.place()).toBeNull();
    expect(f.call.hangup).toHaveBeenCalled();
  });

  it("atendida: fala o áudio enviado", async () => {
    const f = fakes(true);
    const h = (await f.place())!;
    await h.say(Buffer.alloc(3200));
    expect(f.player.play).toHaveBeenCalledOnce();
    expect(f.V.createAudioResource).toHaveBeenCalledWith(expect.anything(), { inputType: "raw" });
  });

  it("ouve até a pausa depois da fala", async () => {
    const f = fakes(true);
    const h = (await f.place())!;
    const heard = h.listen();
    for (const c of [LOUD, LOUD, LOUD, QUIET]) f.stream.emit("data", c);
    await vi.advanceTimersByTimeAsync(1600);
    expect((await heard).length).toBe(4 * 3200);
    expect(f.stream.destroy).toHaveBeenCalled();
  });

  it("silêncio ou ruído curto: desiste em 10 s e não devolve áudio", async () => {
    const f = fakes(true);
    const h = (await f.place())!;
    const heard = h.listen();
    f.stream.emit("data", LOUD); // 100 ms não é fala
    f.stream.emit("data", QUIET);
    await vi.advanceTimersByTimeAsync(10_100);
    expect((await heard).length).toBe(0);
  });

  it("fala sem pausa é cortada em 25 s", async () => {
    const f = fakes(true);
    const h = (await f.place())!;
    let done: Buffer | null = null;
    void h.listen().then((b) => (done = b));
    for (let i = 0; i < 245; i++) {
      f.stream.emit("data", LOUD);
      await vi.advanceTimersByTimeAsync(100);
    }
    expect(done).toBeNull();
    await vi.advanceTimersByTimeAsync(600);
    expect(done!.length).toBe(245 * 3200);
  });

  it("contato desligou: não fala nem ouve mais", async () => {
    const f = fakes(true);
    const h = (await f.place())!;
    f.endCall();
    await vi.advanceTimersByTimeAsync(0);
    expect(h.ended()).toBe(true);
    await h.say(Buffer.alloc(3200));
    expect((await h.listen()).length).toBe(0);
    expect(f.player.play).not.toHaveBeenCalled();
  });
});
