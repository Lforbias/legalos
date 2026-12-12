import { createHash } from "node:crypto";
import { fold, HISTORY_CSV_MAX_ROWS, HISTORY_CSV_MAX_TEXT, parseHistoryCsv, parseWhen, readCsv, type HistoryCsvError } from "./history-csv";
import { normalizeWaId } from "./phone";

/**
 * Importação de conversas por planilha: reconhece o relatório pelo cabeçalho e o traduz em itens do LegalOS.
 * Formatos: o modelo do LegalOS e os relatórios exportados do ChatGuru (Mensagens, Anotações Internas, Chats,
 * Chats Adicionados — este cria só a conversa, no número do escritório indicado). Diálogos e Acessos são reconhecidos, mas não têm equivalente no Chat e não são importados.
 *
 * Fusos dos relatórios do ChatGuru (conferidos cruzando a mesma mensagem em dois relatórios): Mensagens e Chats vêm no
 * horário do escritório; Anotações Internas, Chats Adicionados e Diálogos vêm em UTC.
 */
export type ImportFormat =
  | "legalos" | "chatguru_mensagens" | "chatguru_anotacoes" | "chatguru_chats" | "chatguru_chats_adicionados" | "chatguru_dialogos" | "chatguru_acessos";

export const FORMAT_LABEL: Record<ImportFormat, string> = {
  legalos: "Modelo do LegalOS",
  chatguru_mensagens: "ChatGuru · Mensagens",
  chatguru_anotacoes: "ChatGuru · Anotações Internas",
  chatguru_chats: "ChatGuru · Chats",
  chatguru_chats_adicionados: "ChatGuru · Chats Adicionados",
  chatguru_dialogos: "ChatGuru · Diálogos",
  chatguru_acessos: "ChatGuru · Acessos",
};

export type ImportMessage = {
  kind: "message"; line: number; office: string | null; waId: string; name: string | null; timestamp: Date;
  fromMe: boolean; type: string; text: string | null; author: string | null; automatic: boolean; key: string;
};
export type ImportNote = { kind: "note"; line: number; waId: string; name: string | null; timestamp: Date; text: string; author: string | null; key: string };
export type ImportContact = { kind: "contact"; line: number; office: string | null; waId: string; name: string | null; tags: string[]; createdAt: Date | null; lastAt: Date | null };
export type ImportItem = ImportMessage | ImportNote | ImportContact;

export type ParsedImport = {
  format: ImportFormat;
  total: number;
  items: ImportItem[];
  errors: HistoryCsvError[];
  /** Linhas ignoradas de propósito (não são erro do arquivo), por motivo. */
  skipped: Record<string, number>;
  /** Quando o relatório inteiro não é importado, o porquê. */
  notImported: string | null;
};

const SIGNATURES: [ImportFormat, string[]][] = [
  ["chatguru_mensagens", ["autor", "chat", "nodochat", "chatid", "tipo", "status", "criadoem", "texto"]],
  ["chatguru_anotacoes", ["autor", "chat", "numero", "anotacao", "datadecadastro"]],
  ["chatguru_chats_adicionados", ["aparelho", "usuariodelegado", "nomedochat", "numerowhatsapp", "status", "mensagem", "datacadastro"]],
  ["chatguru_chats", ["nome", "whatsapp", "tags", "cadastro"]],
  ["chatguru_dialogos", ["dialogo", "chat", "numero", "acionadopor", "dataacionado"]],
  ["chatguru_acessos", ["nomedousuario", "emaildousuario", "dataacesso"]],
];

export function detectFormat(headers: string[]): ImportFormat {
  const have = new Set(headers.map(fold));
  return SIGNATURES.find(([, cols]) => cols.every((c) => have.has(c)))?.[0] ?? "legalos";
}

const hash = (s: string) => createHash("sha256").update(s).digest("hex").slice(0, 40);

/** Os textos do ChatGuru vêm com um par de aspas a mais em volta. */
const unwrap = (s: string) => (s.length >= 2 && s.startsWith('"') && s.endsWith('"') ? s.slice(1, -1) : s).replace(/\r\n/g, "\n");

/** Menções do ChatGuru (<span … title='email'>Nome</span>) viram "@Nome"; o restante do HTML sai. */
export function cleanNote(s: string): string {
  return s
    .replace(/<span[^>]*>([\s\S]*?)<\/span>/gi, (_, name: string) => `@${name.trim()}`)
    .replace(/<[^>]+>/g, "")
    .replace(/&nbsp;/g, " ").replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#39;/g, "'")
    .replace(/[ \t]+\n/g, "\n").trim();
}

const blankAuthor = (s: string | undefined) => {
  const a = (s ?? "").trim();
  return !a || a === "N/D" || a === "-" ? null : a;
};

/** Tipos do ChatGuru → tipos do Chat. null = não importar. */
const GURU_TYPE: Record<string, { type: string; label?: string } | null> = {
  chat: { type: "text" }, audio: { type: "audio" }, ptt: { type: "audio" }, document: { type: "document" }, image: { type: "image" },
  video: { type: "video" }, sticker: { type: "sticker" }, vcard: { type: "text", label: "[Contato compartilhado]" },
  call_log: { type: "text", label: "[Registro de ligação]" }, location: { type: "location" }, ciphertext: null,
};

/** O ChatGuru mostra o id de grupo (120363…) como se fosse telefone. */
const isGroup = (raw: string) => {
  const d = raw.replace(/\D/g, "");
  return d.length > 15 && /^(1)?20363/.test(d);
};
const GROUPS = "Mensagens de grupos (o Chat do LegalOS atende conversas individuais)";

function bump(map: Record<string, number>, reason: string) {
  map[reason] = (map[reason] ?? 0) + 1;
}

export function parseImportCsv(raw: string, timeZone: string, now = new Date()): ParsedImport {
  const records = readCsv(raw);
  const headers = records[0] ? Object.keys(records[0]) : (raw.replace(/^﻿/, "").split(/\r?\n/, 1)[0] ?? "").split(/[,;\t]/);
  const format = detectFormat(headers);
  const base: ParsedImport = { format, total: records.length, items: [], errors: [], skipped: {}, notImported: null };

  if (format === "chatguru_dialogos") return { ...base, notImported: "Diálogos é o registro de quando os robôs do ChatGuru foram acionados. Não há equivalente no Chat do LegalOS; as mensagens que eles enviaram vêm no relatório de Mensagens." };
  if (format === "chatguru_acessos") return { ...base, notImported: "Acessos é o registro de entradas da equipe no ChatGuru (com IP). Não é importado: o LegalOS mantém o próprio registro de acessos." };
  if (format === "legalos") {
    const p = parseHistoryCsv(raw, timeZone, now);
    return {
      ...base, total: p.total, errors: p.errors,
      items: p.rows.map((r) => ({ kind: "message", line: r.line, office: r.office, waId: r.waId, name: r.name, timestamp: r.timestamp, fromMe: r.fromMe, type: "text", text: r.text, author: null, automatic: false, key: r.key })),
    };
  }
  if (records.length > HISTORY_CSV_MAX_ROWS) {
    return { ...base, errors: [{ line: 1, message: `O arquivo tem ${records.length.toLocaleString("pt-BR")} linhas; o limite é ${HISTORY_CSV_MAX_ROWS.toLocaleString("pt-BR")} por importação. Exporte por períodos menores.` }] };
  }

  const col = (r: Record<string, string>, name: string) => {
    const k = Object.keys(r).find((h) => fold(h) === name);
    return k ? (r[k] ?? "") : "";
  };
  const limit = now.getTime() + 24 * 3600_000;
  const seen = new Set<string>();

  records.forEach((r, i) => {
    const line = i + 2;
    const fail = (message: string) => void base.errors.push({ line, message });

    if (format === "chatguru_mensagens") {
      const status = fold(col(r, "status"));
      if (status !== "enviada") return bump(base.skipped, "Mensagens que o ChatGuru não conseguiu enviar (Erro/Pendente)");
      const kind = GURU_TYPE[fold(col(r, "tipo"))];
      if (kind === null) return bump(base.skipped, "Mensagens criptografadas que o ChatGuru não leu");
      if (isGroup(col(r, "nodochat"))) return bump(base.skipped, GROUPS);
      const waId = normalizeWaId(col(r, "nodochat"));
      if (!waId) return fail("Número do chat inválido.");
      const timestamp = parseWhen(col(r, "criadoem"), "", timeZone);
      if (!timestamp || timestamp.getTime() > limit) return fail("Data inválida.");
      const text = unwrap(col(r, "texto")).trim();
      if (text.length > HISTORY_CSV_MAX_TEXT) return fail("Mensagem longa demais.");
      const type = kind?.type ?? "text";
      const body = kind?.label ? [kind.label, text].filter(Boolean).join("\n") : text || null;
      if (type === "text" && !body) return bump(base.skipped, "Mensagens vazias");
      const author = blankAuthor(col(r, "autor"));
      // Sem id da mensagem no relatório: a chave vem do conteúdo, para que exportações sobrepostas não dupliquem.
      const key = hash(`m|${waId}|${timestamp.toISOString()}|${type}|${text}|${author ?? ""}`);
      if (seen.has(key)) return bump(base.skipped, "Linhas repetidas no arquivo");
      seen.add(key);
      base.items.push({ kind: "message", line, office: null, waId, name: col(r, "chat").trim() || null, timestamp, fromMe: true, type, text: body, author, automatic: !author, key });
      return;
    }

    if (format === "chatguru_anotacoes") {
      if (isGroup(col(r, "numero"))) return bump(base.skipped, "Anotações em grupos (o Chat do LegalOS atende conversas individuais)");
      const waId = normalizeWaId(col(r, "numero"));
      if (!waId) return fail("Número do chat inválido.");
      const timestamp = parseWhen(col(r, "datadecadastro"), "", "UTC");
      if (!timestamp || timestamp.getTime() > limit) return fail("Data inválida.");
      const text = cleanNote(col(r, "anotacao"));
      if (!text) return bump(base.skipped, "Anotações vazias");
      if (text.length > HISTORY_CSV_MAX_TEXT) return fail("Anotação longa demais.");
      const author = blankAuthor(col(r, "autor"));
      const key = hash(`n|${waId}|${timestamp.toISOString()}|${text}|${author ?? ""}`);
      if (seen.has(key)) return bump(base.skipped, "Linhas repetidas no arquivo");
      seen.add(key);
      base.items.push({ kind: "note", line, waId, name: col(r, "chat").trim() || null, timestamp, text, author, key });
      return;
    }

    if (format === "chatguru_chats") {
      const waId = normalizeWaId(col(r, "whatsapp"));
      if (!waId) return fail("WhatsApp inválido.");
      if (seen.has(waId)) return bump(base.skipped, "Contatos repetidos no arquivo");
      seen.add(waId);
      const tags = col(r, "tags").split(/[,;|]|\s-\s|-/).map((t) => t.trim()).filter((t) => t && t.length <= 60);
      base.items.push({
        kind: "contact", line, office: null, waId, name: col(r, "nome").trim().slice(0, 160) || null, tags: [...new Set(tags)],
        createdAt: parseWhen(col(r, "cadastro"), "", timeZone), lastAt: parseWhen(col(r, "dataultimamsg"), "", timeZone),
      });
      return;
    }

    // chatguru_chats_adicionados: o "Aparelho" é o número do escritório que iniciou a conversa.
    if (fold(col(r, "status")) !== "adicionado") return bump(base.skipped, "Chats que o ChatGuru não conseguiu adicionar (Erro/Pendente)");
    const office = normalizeWaId(col(r, "aparelho"));
    if (!office) return fail("Aparelho (número do escritório) inválido.");
    const waId = normalizeWaId(col(r, "numerowhatsapp"));
    if (!waId) return fail("Número do chat inválido.");
    const timestamp = parseWhen(col(r, "datacadastro"), "", "UTC");
    if (!timestamp || timestamp.getTime() > limit) return fail("Data inválida.");
    const name = col(r, "nomedochat").trim().slice(0, 160) || null;
    if (seen.has(`${office}|${waId}`)) return bump(base.skipped, "Contatos repetidos no arquivo");
    seen.add(`${office}|${waId}`);
    // Só a conversa: a mensagem de abertura também está no relatório de Mensagens (com a assinatura) e duplicaria.
    base.items.push({ kind: "contact", line, office, waId, name, tags: [], createdAt: timestamp, lastAt: null });
  });
  return base;
}
