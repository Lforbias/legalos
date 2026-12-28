/**
 * Leitura do arquivo gerado por "Exportar conversa" do WhatsApp (Android e iPhone, em português ou inglês).
 * Só interpreta o texto: nada é corrigido nem completado. Data e hora ficam como estão no arquivo (hora do celular).
 */
export type ParsedMessage = { sentAt: string; author: string | null; body: string; mediaName: string | null };

// marcas invisíveis de direção que o iPhone coloca no começo das linhas e dos anexos
const MARKS = /[\u200e\u200f\u202a-\u202e\ufeff]/g;
const HEAD = /^(?:\[(\d{1,2})[/.](\d{1,2})[/.](\d{2,4}),? (\d{1,2}):(\d{2})(?::(\d{2}))?(?: ?([AaPp])\.? ?[Mm]\.?)?\] |(\d{1,2})[/.](\d{1,2})[/.](\d{2,4}),? (\d{1,2}):(\d{2})(?::(\d{2}))?(?: ?([AaPp])\.? ?[Mm]\.?)? [-–] )(.*)$/;
const ATTACHED = [/^<(?:anexado|attached): ([^>]+)>\s*/i, /^(.+?\.[A-Za-z0-9]{2,5}) \((?:arquivo anexado|ficheiro anexado|file attached)\)\s*/i];

export const MAX_MESSAGES = 30_000;

export function parseChatText(text: string): ParsedMessage[] {
  const lines = text.split(/\r?\n/);
  type Raw = { d1: number; d2: number; year: number; h: number; m: number; s: number; ap: string; rest: string[] };
  const raw: Raw[] = [];
  for (const original of lines) {
    const line = original.replace(MARKS, "").replace(/[\u00a0\u202f]/g, " ");
    const g = HEAD.exec(line);
    if (g) {
      const o = g[1] !== undefined ? 1 : 8;
      let year = Number(g[o + 2]);
      if (year < 100) year += 2000;
      raw.push({ d1: Number(g[o]), d2: Number(g[o + 1]), year, h: Number(g[o + 3]), m: Number(g[o + 4]), s: Number(g[o + 5] ?? 0), ap: (g[o + 6] ?? "").toLowerCase(), rest: [g[15]!] });
      if (raw.length > MAX_MESSAGES) break;
    } else if (raw.length) raw[raw.length - 1]!.rest.push(line);
  }
  // padrão brasileiro é dia/mês; só inverte quando o arquivo prova que é mês/dia
  const monthFirst = raw.some((r) => r.d2 > 12) && !raw.some((r) => r.d1 > 12);
  const p = (n: number) => String(n).padStart(2, "0");
  return raw.map((r) => {
    const day = monthFirst ? r.d2 : r.d1;
    const month = monthFirst ? r.d1 : r.d2;
    const hour = r.ap ? (r.h % 12) + (r.ap === "p" ? 12 : 0) : r.h;
    const [first = "", ...more] = r.rest;
    const who = /^([^:]{1,100}?): (.*)$/.exec(first) ?? /^([^:]{1,100}?):$/.exec(first);
    let body = [who ? (who[2] ?? "") : first, ...more].join("\n").replace(/\n+$/, "");
    let mediaName: string | null = null;
    for (const re of ATTACHED) {
      const a = re.exec(body);
      if (a) {
        mediaName = a[1]!.trim();
        body = body.slice(a[0].length);
        break;
      }
    }
    return { sentAt: `${r.year}-${p(month)}-${p(day)} ${p(hour)}:${p(r.m)}:${p(r.s)}`, author: who ? who[1]!.trim() : null, body, mediaName };
  });
}

export type MediaKind = "audio" | "image" | "video" | "file";
export function mediaKind(name: string): MediaKind {
  const ext = name.split(".").pop()?.toLowerCase() ?? "";
  if (["opus", "ogg", "mp3", "m4a", "aac", "amr", "wav"].includes(ext)) return "audio";
  if (["jpg", "jpeg", "png", "webp", "gif"].includes(ext)) return "image";
  if (["mp4", "3gp", "mov"].includes(ext)) return "video";
  return "file";
}

/** "2024-03-12 14:05:33" → "12/03/2024 14:05:33" */
export const chatDate = (sentAt: string) => `${sentAt.slice(8, 10)}/${sentAt.slice(5, 7)}/${sentAt.slice(0, 4)} ${sentAt.slice(11)}`;
