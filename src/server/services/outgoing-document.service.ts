import { db } from "@/lib/db/client";
import { logger } from "@/lib/logging/logger";
import { extractText } from "@/lib/ocr/extract";
import { ConflictError } from "@/lib/permissions/check";
import { extractCpfs } from "@/lib/signatures/identity";
import { formatCpf } from "@/lib/validation/br-documents";
import { can, type TenantContext } from "@/server/context";

/**
 * Trava do documento enviado à pessoa errada. Lê o arquivo aqui no servidor (sem IA) e segura o envio só quando
 * ele traz o CPF de OUTRO cliente do escritório e não traz o do dono da conversa. Cônjuge, sócio ou advogado que
 * não são clientes não seguram nada.
 */

const READABLE = new Set(["pdf", "docx", "txt", "png", "jpg", "jpeg"]);
const DOCUMENTS = new Set([...READABLE, "doc", "xls", "xlsx", "ppt", "pptx"]);
const MAX_PAGES = 3;

export class DocumentHeldError extends ConflictError {
  constructor(message: string, readonly otherClientIds: string[]) {
    super(message);
    this.name = "DocumentHeldError";
  }
}

export type DocumentCheck = { held: DocumentHeldError | null; warning: string | null };
const PASS: DocumentCheck = { held: null, warning: null };
const notChecked = (why: string): DocumentCheck => ({ held: null, warning: `Arquivo enviado sem conferência de CPF: ${why}.` });

export async function checkOutgoingDocument(ctx: TenantContext, conversationClientId: string | null, ext: string, buffer: Buffer): Promise<DocumentCheck> {
  if (!DOCUMENTS.has(ext)) return PASS;
  const org = ctx.organizationId;
  const owner = conversationClientId ? await db.client.findFirst({ where: { id: conversationClientId, organizationId: org }, select: { name: true, document: true } }) : null;
  const ownerCpf = owner?.document?.replace(/\D/g, "") ?? "";
  if (!owner || ownerCpf.length !== 11) return notChecked("a conversa não está ligada a um cliente com CPF no cadastro");
  if (!READABLE.has(ext)) return notChecked("este formato não é lido");
  const read = await extractText(buffer, ext, { maxPages: MAX_PAGES }).catch((e) => {
    logger.warn("outgoing_document.read_failed", { error: String(e) });
    return null;
  });
  if (!read || read.status !== "EXTRACTED") return notChecked("não foi possível ler o texto do arquivo");
  const cpfs = extractCpfs(read.text);
  if (!cpfs.length || cpfs.includes(ownerCpf)) return PASS;
  const others = await db.client.findMany({
    where: { organizationId: org, deletedAt: null, id: { not: conversationClientId! }, document: { in: cpfs.flatMap((c) => [c, formatCpf(c)]) } },
    select: { id: true, name: true },
    orderBy: { name: "asc" },
    take: 5,
  });
  if (!others.length) return PASS;
  const who = can(ctx, "clients:read") ? others.map((o) => o.name).join(" e ") : "outro cliente do escritório";
  return { held: new DocumentHeldError(`Envio segurado: este arquivo traz o CPF de ${who} e a conversa é de ${owner.name}.`, others.map((o) => o.id)), warning: null };
}
