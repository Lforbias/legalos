/**
 * Converte o QR de EXPORTAÇÃO do Google Authenticator ("Transferir contas": otpauth-migration://offline?data=...) no
 * formato padrão otpauth://totp/... aceito pelo cofre. Puro (navegador e servidor), sem dependências.
 * Só aceita TOTP com SHA1, 6 dígitos — o mesmo perfil exigido por `parseCourtOtpSecret`.
 */
type OtpEntry = { secret: Uint8Array; name: string; issuer: string; algorithm: number; digits: number; type: number };

function base64ToBytes(b64: string): Uint8Array {
  const normalized = b64.replace(/-/g, "+").replace(/_/g, "/").replace(/\s/g, "");
  const bin = atob(normalized + "=".repeat((4 - (normalized.length % 4)) % 4));
  return Uint8Array.from(bin, (c) => c.charCodeAt(0));
}

function toBase32(bytes: Uint8Array): string {
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
  let bits = 0, value = 0, out = "";
  for (const byte of bytes) {
    value = (value << 8) | byte; bits += 8;
    while (bits >= 5) { out += alphabet[(value >>> (bits - 5)) & 31]; bits -= 5; }
  }
  if (bits > 0) out += alphabet[(value << (5 - bits)) & 31];
  return out;
}

function readVarint(buf: Uint8Array, pos: { i: number }): number {
  let result = 0, shift = 0;
  for (;;) {
    if (pos.i >= buf.length) throw new Error("QR de exportação corrompido.");
    const b = buf[pos.i++]!;
    result += (b & 0x7f) * 2 ** shift;
    if (!(b & 0x80)) return result;
    shift += 7;
    if (shift > 49) throw new Error("QR de exportação corrompido.");
  }
}

/** Lê os campos de uma mensagem protobuf; devolve [campo, tipo, valor] (valor = número ou bytes). */
function fields(buf: Uint8Array): Array<[number, number | Uint8Array]> {
  const out: Array<[number, number | Uint8Array]> = [];
  const pos = { i: 0 };
  while (pos.i < buf.length) {
    const key = readVarint(buf, pos);
    const field = Math.floor(key / 8), wire = key & 7;
    if (wire === 0) out.push([field, readVarint(buf, pos)]);
    else if (wire === 2) {
      const len = readVarint(buf, pos);
      if (pos.i + len > buf.length) throw new Error("QR de exportação corrompido.");
      out.push([field, buf.subarray(pos.i, pos.i + len)]);
      pos.i += len;
    } else if (wire === 1) pos.i += 8;
    else if (wire === 5) pos.i += 4;
    else throw new Error("QR de exportação em formato desconhecido.");
  }
  return out;
}

const text = (v: number | Uint8Array) => (typeof v === "number" ? "" : new TextDecoder().decode(v));

export function isOtpMigrationUri(raw: string): boolean {
  return raw.trim().toLowerCase().startsWith("otpauth-migration://");
}

/** Devolve um otpauth://totp/... da conta do tribunal contida no QR de exportação. */
export function otpMigrationToOtpauth(raw: string, preferIssuer = /eproc|tj|trf|trt|pje|jus/i): string {
  let url: URL;
  try { url = new URL(raw.trim()); } catch { throw new Error("QR de exportação do autenticador inválido."); }
  const data = url.searchParams.get("data");
  if (!data) throw new Error("QR de exportação do autenticador sem dados.");
  const entries: OtpEntry[] = fields(base64ToBytes(data)).filter(([f, v]) => f === 1 && typeof v !== "number").map(([, v]) => {
    const e: OtpEntry = { secret: new Uint8Array(), name: "", issuer: "", algorithm: 0, digits: 0, type: 0 };
    for (const [f, val] of fields(v as Uint8Array)) {
      if (f === 1 && typeof val !== "number") e.secret = val;
      else if (f === 2) e.name = text(val);
      else if (f === 3) e.issuer = text(val);
      else if (f === 4 && typeof val === "number") e.algorithm = val;
      else if (f === 5 && typeof val === "number") e.digits = val;
      else if (f === 6 && typeof val === "number") e.type = val;
    }
    return e;
  });
  const totp = entries.filter((e) => e.type === 2 && e.secret.length > 0);
  if (!totp.length) throw new Error("Esse QR de exportação não contém nenhuma conta TOTP.");
  const preferred = totp.filter((e) => preferIssuer.test(`${e.issuer} ${e.name}`));
  const chosen = totp.length === 1 ? totp[0] : preferred.length === 1 ? preferred[0] : null;
  if (!chosen) throw new Error(`Esse QR exporta ${totp.length} contas. No autenticador, exporte só a conta do tribunal e envie de novo.`);
  if (![0, 1].includes(chosen.algorithm) || ![0, 1].includes(chosen.digits)) {
    throw new Error("Esta conta do autenticador não usa SHA1 com 6 dígitos, que é o padrão exigido pelo tribunal.");
  }
  const label = encodeURIComponent(chosen.issuer ? `${chosen.issuer}:${chosen.name}` : chosen.name || "tribunal");
  const issuer = chosen.issuer ? `&issuer=${encodeURIComponent(chosen.issuer)}` : "";
  return `otpauth://totp/${label}?secret=${toBase32(chosen.secret)}${issuer}&algorithm=SHA1&digits=6&period=30`;
}
