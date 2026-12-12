import { describe, expect, it } from "vitest";
import { opusPacketSamples, webmOpusToOgg, WebmRemuxError } from "@/lib/audio/webm-to-ogg";

// Monta um WebM mínimo como o do MediaRecorder do Chrome: Segment e Cluster com tamanho desconhecido.
const vint = (n: number) => {
  for (let len = 1; len <= 8; len++) if (n < 2 ** (7 * len) - 1) {
    const out = new Array<number>(len);
    let v = n;
    for (let i = len - 1; i >= 0; i--) { out[i] = v & 0xff; v = Math.floor(v / 256); }
    out[0]! |= 0x80 >> (len - 1);
    return out;
  }
  throw new Error("grande");
};
const idBytes = (id: number) => { const o: number[] = []; let v = id; while (v) { o.unshift(v & 0xff); v = Math.floor(v / 256); } return o; };
const el = (id: number, data: number[]) => [...idBytes(id), ...vint(data.length), ...data];
const unknown = (id: number) => [...idBytes(id), 0x01, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff];
const str = (s: string) => [...new TextEncoder().encode(s)];

function fakeWebm(packets: number[][], withHead = true) {
  const head = [...str("OpusHead"), 1, 1, 0x38, 0x01, 0x80, 0xbb, 0, 0, 0, 0, 0];
  const entry = el(0xae, [...el(0xd7, [1]), ...el(0x86, str("A_OPUS")), ...(withHead ? el(0x63a2, head) : []), ...el(0xe1, el(0x9f, [1]))]);
  const blocks = packets.flatMap((p, i) => el(0xa3, [0x81, 0, i * 20, 0x80, ...p]));
  return new Uint8Array([...el(0x1a45dfa3, el(0x4282, str("webm"))), ...unknown(0x18538067), ...el(0x1654ae6b, entry), ...unknown(0x1f43b675), ...el(0xe7, [0]), ...blocks]);
}

function pages(ogg: Uint8Array) {
  const out: { flags: number; granule: number; seq: number; packets: Uint8Array[] }[] = [];
  let p = 0;
  while (p < ogg.length) {
    expect(new TextDecoder().decode(ogg.subarray(p, p + 4))).toBe("OggS");
    const dv = new DataView(ogg.buffer, ogg.byteOffset + p);
    const n = ogg[p + 26]!;
    const lacing = [...ogg.subarray(p + 27, p + 27 + n)];
    let o = p + 27 + n;
    const packets: Uint8Array[] = [];
    let cur = 0;
    for (const l of lacing) { cur += l; if (l < 255) { packets.push(ogg.subarray(o, o + cur)); o += cur; cur = 0; } }
    out.push({ flags: ogg[p + 5]!, granule: dv.getUint32(6, true), seq: dv.getUint32(18, true), packets });
    p = o;
  }
  return out;
}

describe("webm → ogg (mensagem de voz)", () => {
  it("conta amostras pelo TOC do Opus", () => {
    expect(opusPacketSamples(new Uint8Array([0xf8]))).toBe(960); // CELT 20 ms, 1 quadro
    expect(opusPacketSamples(new Uint8Array([0x78]))).toBe(960); // híbrido 20 ms
    expect(opusPacketSamples(new Uint8Array([0x03, 0x03]))).toBe(480 * 3); // SILK 10 ms, 3 quadros
    expect(opusPacketSamples(new Uint8Array([0xf9]))).toBe(1920); // 2 quadros
  });

  it("reempacota os pacotes Opus em páginas Ogg válidas", () => {
    const packets = Array.from({ length: 120 }, (_, i) => [0xf8, i, ...new Array(300).fill(7)]);
    const { ogg, seconds } = webmOpusToOgg(fakeWebm(packets));
    const ps = pages(ogg);
    expect(new TextDecoder().decode(ps[0]!.packets[0]!.subarray(0, 8))).toBe("OpusHead");
    expect(ps[0]!.flags).toBe(0x02);
    expect(new TextDecoder().decode(ps[1]!.packets[0]!.subarray(0, 8))).toBe("OpusTags");
    expect(ps.at(-1)!.flags).toBe(0x04);
    expect(ps.map((x) => x.seq)).toEqual(ps.map((_, i) => i));
    const audio = ps.slice(2).flatMap((x) => x.packets);
    expect(audio).toHaveLength(120);
    expect([...audio[5]!.subarray(0, 2)]).toEqual([0xf8, 5]);
    expect(audio[5]!.length).toBe(302);
    expect(ps.at(-1)!.granule).toBe(120 * 960);
    expect(seconds).toBeCloseTo((120 * 960 - 312) / 48000, 5);
  });

  it("gera o cabeçalho quando o WebM não traz CodecPrivate", () => {
    const { ogg } = webmOpusToOgg(fakeWebm([[0xf8, 1, 2, 3]], false));
    const head = pages(ogg)[0]!.packets[0]!;
    expect(new TextDecoder().decode(head.subarray(0, 8))).toBe("OpusHead");
    expect(head[9]).toBe(1);
  });

  it("recusa WebM sem áudio", () => {
    expect(() => webmOpusToOgg(fakeWebm([]))).toThrow(WebmRemuxError);
  });
});
