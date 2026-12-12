import { createHash } from "node:crypto";
import { parseCsv } from "@/lib/import/csv";
import { zonedToUtc } from "@/lib/dates/zoned";
import { normalizeWaId } from "./phone";

/**
 * Importação manual do histórico de conversas do WhatsApp por planilha CSV.
 * Complementa a importação automática que acontece quando o QR-Code é lido: grava as mesmas mensagens "históricas"
 * (sem disparar automações, fila ou contadores). Reimportar o mesmo arquivo não duplica mensagens.
 *
 * Colunas (cabeçalho obrigatório; aceita "," ou ";"; maiúsculas e acentos são ignorados):
 *   telefone  – número com DDD (o 55 é acrescentado quando faltar)
 *   nome      – opcional, nome do contato
 *   data      – 31/12/2025 14:30, 31/12/2025 14:30:15, 2025-12-31 14:30 ou ISO com fuso; "hora" pode vir em coluna própria
 *   direcao   – recebida (do cliente) ou enviada (pelo escritório)
 *   mensagem  – texto da mensagem
 *   numero_escritorio – opcional: número do escritório que enviou/recebeu. Mensagens de números que não estão
 *                       cadastrados no LegalOS são descartadas; sem a coluna, vale o número escolhido na tela.
 */
export { HISTORY_CSV_MAX_BYTES, HISTORY_CSV_TEMPLATE } from "./history-csv-template";
export const HISTORY_CSV_MAX_ROWS = 20_000;
export const HISTORY_CSV_MAX_TEXT = 65_536; // limite do próprio WhatsApp

export type HistoryCsvRow = { line: number; office: string | null; waId: string; name: string | null; timestamp: Date; fromMe: boolean; text: string; key: string };
export type HistoryCsvError = { line: number; message: string };
export type HistoryCsvParsed = { rows: HistoryCsvRow[]; errors: HistoryCsvError[]; total: number };

/** Remove meio-emoji (surrogate sem par) e o caractere nulo, que o banco recusa. Acontece em exportações de outros sistemas. */
export const cleanText = (s: string) => s.replace(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]|\u0000/g, "");

export const fold = (s: string) => s.replace(/[º°]/g, "o").replace(/ª/g, "a").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[^a-z0-9]/g, "");

const COLUMNS: Record<"office" | "phone" | "name" | "date" | "time" | "dir" | "text", string[]> = {
  office: ["numeroescritorio", "numerodoescritorio", "telefoneescritorio", "nossonumero", "numerowhatsappescritorio", "canal", "numerocanal"],
  phone: ["telefone", "fone", "celular", "whatsapp", "numero", "phone", "contatotelefone"],
  name: ["nome", "contato", "nomedocontato", "name", "cliente"],
  date: ["data", "datahora", "quando", "date", "datetime", "timestamp", "enviadaem"],
  time: ["hora", "horario", "time"],
  dir: ["direcao", "sentido", "tipo", "origem", "remetente", "de", "direction"],
  text: ["mensagem", "texto", "conteudo", "message", "text", "body"],
};

const IN = new Set(["recebida", "recebido", "entrada", "cliente", "contato", "in", "inbound", "r"]);
const OUT = new Set(["enviada", "enviado", "saida", "escritorio", "eu", "atendente", "out", "outbound", "e"]);

/** Data/hora em texto (31/12/2025 14:30, 31-12-2025 14:30:15, 2025-12-31 14:30 ou ISO com fuso) → instante, no fuso informado. */
export function parseWhen(dateRaw: string, timeRaw: string, timeZone: string): Date | null {
  const s = `${dateRaw} ${timeRaw}`.trim().replace(/\s+/g, " ");
  if (!s) return null;
  // ISO com fuso explícito (Z ou ±hh:mm): o instante já é absoluto.
  if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:?\d{2})$/i.test(s)) {
    const d = new Date(s);
    return Number.isNaN(d.getTime()) ? null : d;
  }
  let y: number, m: number, d: number;
  let rest: string;
  const br = /^(\d{1,2})[/-](\d{1,2})[/-](\d{2}|\d{4})(?:,?\s+|$)(.*)$/.exec(s);
  const iso = /^(\d{4})-(\d{2})-(\d{2})(?:[T\s]|$)(.*)$/.exec(s);
  if (br) {
    d = Number(br[1]); m = Number(br[2]); y = Number(br[3]); rest = br[4] ?? "";
    if (y < 100) y += 2000;
  } else if (iso) {
    y = Number(iso[1]); m = Number(iso[2]); d = Number(iso[3]); rest = iso[4] ?? "";
  } else return null;
  const t = /^(\d{1,2}):(\d{2})(?::(\d{2}))?$/.exec(rest.trim() || "00:00");
  if (!t) return null;
  const hh = Number(t[1]), mm = Number(t[2]), ss = Number(t[3] ?? 0);
  if (m < 1 || m > 12 || d < 1 || d > 31 || hh > 23 || mm > 59 || ss > 59) return null;
  const check = new Date(Date.UTC(y, m - 1, d));
  if (check.getUTCMonth() !== m - 1) return null; // 31/02, por exemplo
  const ymd = `${y}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
  const base = zonedToUtc(ymd, `${String(hh).padStart(2, "0")}:${String(mm).padStart(2, "0")}`, timeZone);
  return new Date(base.getTime() + ss * 1000);
}

/** Lê o CSV com o separador do cabeçalho. Não usa normalizeDelimiter: ele trocaria as vírgulas soltas do texto das mensagens. */
export function readCsv(input: string): Record<string, string>[] {
  const raw = cleanText(input);
  const header = raw.replace(/^\uFEFF/, "").split(/\r?\n/, 1)[0] ?? "";
  const delimiter = header.includes(";") && !header.includes(",") ? ";" : header.includes("\t") && !header.includes(",") ? "\t" : ",";
  return parseCsv(raw, delimiter);
}

/** Lê e valida o CSV. Não toca no banco. `key` identifica a mensagem de forma estável (mesmo arquivo → mesma chave). */
export function parseHistoryCsv(raw: string, timeZone: string, now = new Date()): HistoryCsvParsed {
  const records = readCsv(raw);
  if (!records.length) return { rows: [], errors: [{ line: 1, message: "O arquivo está vazio ou só tem o cabeçalho." }], total: 0 };
  if (records.length > HISTORY_CSV_MAX_ROWS) {
    return { rows: [], errors: [{ line: 1, message: `O arquivo tem ${records.length.toLocaleString("pt-BR")} linhas; o limite é ${HISTORY_CSV_MAX_ROWS.toLocaleString("pt-BR")} por importação. Divida em partes.` }], total: records.length };
  }
  const headers = Object.keys(records[0]!);
  const pick = (aliases: string[]) => headers.find((h) => aliases.includes(fold(h)));
  const col = {
    office: pick(COLUMNS.office), phone: pick(COLUMNS.phone), name: pick(COLUMNS.name), date: pick(COLUMNS.date),
    time: pick(COLUMNS.time), dir: pick(COLUMNS.dir), text: pick(COLUMNS.text),
  };
  const missing = [!col.phone && "telefone", !col.date && "data", !col.dir && "direcao", !col.text && "mensagem"].filter(Boolean);
  if (missing.length) {
    return { rows: [], errors: [{ line: 1, message: `Faltam as colunas: ${missing.join(", ")}. Baixe o modelo para ver o formato.` }], total: records.length };
  }

  const rows: HistoryCsvRow[] = [];
  const errors: HistoryCsvError[] = [];
  const seen = new Map<string, number>();
  const limit = now.getTime() + 24 * 3600_000;
  records.forEach((r, i) => {
    const line = i + 2; // linha 1 é o cabeçalho (aproximação: campos com quebra de linha ocupam mais de uma linha no arquivo)
    const officeRaw = col.office ? (r[col.office] ?? "").trim() : "";
    const office = officeRaw ? normalizeWaId(officeRaw) : null;
    if (officeRaw && !office) return void errors.push({ line, message: "Número do escritório inválido." });
    const waId = normalizeWaId(r[col.phone!] ?? "");
    if (!waId) return void errors.push({ line, message: "Telefone inválido. Use DDD + número (ex.: 11987654321)." });
    const timestamp = parseWhen(r[col.date!] ?? "", col.time ? (r[col.time] ?? "") : "", timeZone);
    if (!timestamp) return void errors.push({ line, message: "Data inválida. Use 31/12/2025 14:30 ou 2025-12-31 14:30." });
    if (timestamp.getTime() > limit) return void errors.push({ line, message: "A data está no futuro." });
    const dir = fold(r[col.dir!] ?? "");
    const fromMe = OUT.has(dir) ? true : IN.has(dir) ? false : null;
    if (fromMe === null) return void errors.push({ line, message: 'Direção inválida. Use "recebida" (do cliente) ou "enviada" (pelo escritório).' });
    const text = (r[col.text!] ?? "").replace(/\r\n/g, "\n");
    if (!text.trim()) return void errors.push({ line, message: "Mensagem vazia." });
    if (text.length > HISTORY_CSV_MAX_TEXT) return void errors.push({ line, message: `Mensagem com mais de ${HISTORY_CSV_MAX_TEXT.toLocaleString("pt-BR")} caracteres.` });
    const name = col.name ? (r[col.name] ?? "").trim().slice(0, 160) || null : null;
    // Mensagens idênticas no mesmo minuto (ex.: dois "ok") são distintas: a ordem de ocorrência entra na chave.
    const base = `${waId}|${timestamp.toISOString()}|${fromMe ? "O" : "I"}|${text}`;
    const n = (seen.get(base) ?? 0) + 1;
    seen.set(base, n);
    const key = createHash("sha256").update(`${base}|${n}`).digest("hex").slice(0, 40);
    rows.push({ line, office, waId, name, timestamp, fromMe, text, key });
  });
  return { rows, errors, total: records.length };
}
