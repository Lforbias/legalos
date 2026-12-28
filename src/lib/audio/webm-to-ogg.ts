/**
 * Reempacota áudio Opus gravado pelo navegador em WebM (Chrome/Edge) para Ogg/Opus, o formato da
 * "mensagem de voz" do WhatsApp. Não recodifica: só move os pacotes Opus de um contêiner para o outro,
 * então é instantâneo e não perde qualidade. Roda no navegador e no Node (sem dependências).
 */

const ID = { segment: 0x18538067, tracks: 0x1654ae6b, trackEntry: 0xae, trackNumber: 0xd7, codecId: 0x86, codecPrivate: 0x63a2, audio: 0xe1, channels: 0x9f, cluster: 0x1f43b675, simpleBlock: 0xa3, blockGroup: 0xa0, block: 0xa1 } as const;
const MASTER = new Set<number>([ID.segment, ID.tracks, ID.trackEntry, ID.audio, ID.cluster, ID.blockGroup]);

export class WebmRemuxError extends Error {}

function readId(b: Uint8Array, p: number): [id: number, len: number] {
  const first = b[p];
  if (first === undefined) throw new WebmRemuxError("WebM truncado.");
  let len = 1;
  while (len <= 4 && !(first & (0x80 >> (len - 1)))) len++;
  if (len > 4 || p + len > b.length) throw new WebmRemuxError("WebM inválido.");
  let id = 0;
  for (let i = 0; i < len; i++) id = id * 256 + b[p + i]!;
  return [id, len];
}

/** Tamanho (VINT). `null` = tamanho desconhecido (gravação ao vivo). */
function readSize(b: Uint8Array, p: number): [size: number | null, len: number] {
  const first = b[p];
  if (first === undefined) throw new WebmRemuxError("WebM truncado.");
  let len = 1;
  while (len <= 8 && !(first & (0x80 >> (len - 1)))) len++;
  if (len > 8 || p + len > b.length) throw new WebmRemuxError("WebM inválido.");
  let v = first & (0xff >> len);
  let allOnes = v === 0xff >> len;
  for (let i = 1; i < len; i++) {
    const x = b[p + i]!;
    if (x !== 0xff) allOnes = false;
    v = v * 256 + x;
  }
  return [allOnes ? null : v, len];
}

function readUint(b: Uint8Array, p: number, n: number): number {
  let v = 0;
  for (let i = 0; i < n; i++) v = v * 256 + b[p + i]!;
  return v;
}

/** Amostras (a 48 kHz) de um pacote Opus, pelo byte TOC (RFC 6716 §3.1). */
export function opusPacketSamples(pkt: Uint8Array): number {
  const toc = pkt[0];
  if (toc === undefined) return 0;
  const config = toc >> 3;
  const tenthsMs = config < 12 ? [100, 200, 400, 600][config % 4]! : config < 16 ? [100, 200][config % 2]! : [25, 50, 100, 200][config % 4]!;
  const c = toc & 3;
  const frames = c === 0 ? 1 : c === 3 ? (pkt[1] ?? 0) & 0x3f : 2;
  return (tenthsMs * 48 * frames) / 10;
}

type Parsed = { head: Uint8Array | null; channels: number; packets: Uint8Array[] };

function parseWebm(b: Uint8Array): Parsed {
  let p = 0;
  let codec = "";
  let head: Uint8Array | null = null;
  let channels = 1;
  let audioTrack: number | null = null;
  let entryTrack: number | null = null;
  const packets: Uint8Array[] = [];
  const blocks: { track: number; data: Uint8Array }[] = [];
  while (p < b.length) {
    const [id, idLen] = readId(b, p);
    const [size, sizeLen] = readSize(b, p + idLen);
    const start = p + idLen + sizeLen;
    if (MASTER.has(id)) {
      if (id === ID.trackEntry) entryTrack = null;
      p = start;
      continue;
    }
    if (size === null) break;
    const end = Math.min(start + size, b.length);
    const data = b.subarray(start, end);
    if (id === ID.trackNumber) entryTrack = readUint(b, start, size);
    else if (id === ID.codecId) {
      codec = new TextDecoder().decode(data);
      if (codec === "A_OPUS") audioTrack = entryTrack ?? 1;
    } else if (id === ID.codecPrivate) head = data.slice();
    else if (id === ID.channels) channels = readUint(b, start, size) || 1;
    else if (id === ID.simpleBlock || id === ID.block) {
      const [track, tLen] = readSize(b, start);
      const flags = b[start + tLen + 2] ?? 0;
      if (flags & 0x06) throw new WebmRemuxError("WebM com lacing não é suportado.");
      blocks.push({ track: track ?? 0, data: b.subarray(start + tLen + 3, end) });
    }
    p = end;
  }
  if (codec && codec !== "A_OPUS") throw new WebmRemuxError("O áudio gravado não é Opus.");
  for (const bl of blocks) if (audioTrack === null || bl.track === audioTrack) packets.push(bl.data);
  if (!packets.length) throw new WebmRemuxError("Nenhum áudio encontrado na gravação.");
  return { head: head && new TextDecoder().decode(head.subarray(0, 8)) === "OpusHead" ? head : null, channels, packets };
}

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let r = i << 24;
    for (let j = 0; j < 8; j++) r = r & 0x80000000 ? (r << 1) ^ 0x04c11db7 : r << 1;
    t[i] = r >>> 0;
  }
  return t;
})();

function oggCrc(page: Uint8Array): number {
  let crc = 0;
  for (const x of page) crc = ((crc << 8) ^ CRC_TABLE[((crc >>> 24) & 0xff) ^ x]!) >>> 0;
  return crc;
}

function oggPage(packets: Uint8Array[], granule: number, serial: number, seq: number, flags: number): Uint8Array {
  const lacing: number[] = [];
  for (const pkt of packets) {
    let n = pkt.length;
    while (n >= 255) {
      lacing.push(255);
      n -= 255;
    }
    lacing.push(n);
  }
  const bodyLen = packets.reduce((s, x) => s + x.length, 0);
  const page = new Uint8Array(27 + lacing.length + bodyLen);
  const dv = new DataView(page.buffer);
  page.set([0x4f, 0x67, 0x67, 0x53], 0); // "OggS"
  page[4] = 0;
  page[5] = flags;
  dv.setUint32(6, granule % 0x100000000, true);
  dv.setUint32(10, Math.floor(granule / 0x100000000), true);
  dv.setUint32(14, serial, true);
  dv.setUint32(18, seq, true);
  page[26] = lacing.length;
  page.set(lacing, 27);
  let o = 27 + lacing.length;
  for (const pkt of packets) {
    page.set(pkt, o);
    o += pkt.length;
  }
  dv.setUint32(22, oggCrc(page), true);
  return page;
}

function opusHead(channels: number): Uint8Array {
  const h = new Uint8Array(19);
  const dv = new DataView(h.buffer);
  h.set(new TextEncoder().encode("OpusHead"), 0);
  h[8] = 1;
  h[9] = Math.min(2, Math.max(1, channels));
  dv.setUint16(10, 312, true);
  dv.setUint32(12, 48000, true);
  return h;
}

function opusTags(): Uint8Array {
  const vendor = new TextEncoder().encode("LegalOS");
  const t = new Uint8Array(8 + 4 + vendor.length + 4);
  const dv = new DataView(t.buffer);
  t.set(new TextEncoder().encode("OpusTags"), 0);
  dv.setUint32(8, vendor.length, true);
  t.set(vendor, 12);
  return t;
}

/** WebM (Opus) → Ogg/Opus. Devolve também a duração em segundos. */
export function webmOpusToOgg(webm: Uint8Array, serial = 0x4c4f5331): { ogg: Uint8Array; seconds: number } {
  const { head, channels, packets } = parseWebm(webm);
  const pages: Uint8Array[] = [oggPage([head ?? opusHead(channels)], 0, serial, 0, 0x02), oggPage([opusTags()], 0, serial, 1, 0)];
  let seq = 2;
  let granule = 0;
  let batch: Uint8Array[] = [];
  let segs = 0;
  for (let i = 0; i < packets.length; i++) {
    const pkt = packets[i]!;
    const need = Math.floor(pkt.length / 255) + 1;
    if (batch.length && (segs + need > 255 || batch.length >= 50)) {
      pages.push(oggPage(batch, granule, serial, seq++, 0));
      batch = [];
      segs = 0;
    }
    batch.push(pkt);
    segs += need;
    granule += opusPacketSamples(pkt);
  }
  pages.push(oggPage(batch, granule, serial, seq, 0x04));
  const total = pages.reduce((s, x) => s + x.length, 0);
  const ogg = new Uint8Array(total);
  let o = 0;
  for (const pg of pages) {
    ogg.set(pg, o);
    o += pg.length;
  }
  const preskip = head ? new DataView(head.buffer, head.byteOffset).getUint16(10, true) : 312;
  return { ogg, seconds: Math.max(0, granule - preskip) / 48000 };
}
