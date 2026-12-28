import { MniError } from "./xml";

const param = (header: string, name: string) => new RegExp(`${name}\\s*=\\s*(?:"([^"]*)"|([^;\\s]+))`, "i").exec(header)?.slice(1).find(Boolean) ?? null;
const bare = (id: string) => id.trim().replace(/^<|>$/g, "");

/**
 * Corpo da resposta SOAP como texto. Em MTOM/XOP (`multipart/related`) os documentos chegam como anexos binários
 * referenciados por `<xop:Include href="cid:…">`; aqui eles voltam para dentro do XML em base64.
 */
export function decodeSoapBody(contentType: string | undefined, body: Buffer): string {
  if (!/^\s*multipart\/related/i.test(contentType ?? "")) return body.toString("utf8");
  const bad = () => new MniError("O tribunal respondeu em formato MTOM incompleto ou inválido.");
  const boundary = param(contentType!, "boundary");
  if (!boundary) throw bad();
  const mark = Buffer.from(`--${boundary}`);
  const parts: { id: string; data: Buffer }[] = [];
  let at = body.indexOf(mark);
  let closed = false;
  while (at >= 0) {
    const start = at + mark.length;
    if (body.subarray(start, start + 2).toString("latin1") === "--") { closed = true; break; }
    const next = body.indexOf(mark, start);
    if (next < 0) break;
    const part = body.subarray(start, next);
    const sep = part.indexOf("\r\n\r\n");
    if (sep < 0) throw bad();
    const headers = part.subarray(0, sep).toString("latin1");
    let data = part.subarray(sep + 4, part.length - 2); // tira o CRLF antes do próximo separador
    const encoding = /content-transfer-encoding:\s*([^\r\n]+)/i.exec(headers)?.[1]?.trim().toLowerCase();
    if (encoding === "base64") data = Buffer.from(data.toString("latin1"), "base64");
    parts.push({ id: bare(/content-id:\s*([^\r\n]+)/i.exec(headers)?.[1] ?? ""), data });
    at = next;
  }
  const rootId = param(contentType!, "start");
  const root = (rootId ? parts.find((p) => p.id === bare(rootId)) : undefined) ?? parts[0];
  if (!closed || !root) throw bad();
  return root.data.toString("utf8").replace(/<(?:[\w.-]+:)?Include\b[^>]*?\bhref\s*=\s*["']cid:([^"']+)["'][^>]*?(?:\/>|>\s*<\/(?:[\w.-]+:)?Include>)/g, (_m, cid: string) => {
    let id = cid;
    try { id = decodeURIComponent(cid); } catch { /* usa como veio */ }
    const found = parts.find((p) => p.id === id || p.id === cid);
    if (!found) throw bad();
    return found.data.toString("base64");
  });
}
