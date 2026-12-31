/** Domínio de e-mail conferido por registro TXT no DNS. Só depois de conferido o escritório é sugerido a quem tem aquele e-mail. */
import { randomBytes } from "node:crypto";
import { resolveTxt } from "node:dns/promises";
import { db } from "@/lib/db/client";
import { ConflictError, NotFoundError, ValidationError } from "@/lib/permissions/check";
import { audit } from "./audit.service";
import { assertPlatform, type PlatformCtx } from "./platform.service";

type Entry = { domain: string; token: string; verifiedAt: string | null };
const PUBLIC_MAIL = new Set(["gmail.com", "hotmail.com", "outlook.com", "outlook.com.br", "live.com", "yahoo.com", "yahoo.com.br", "icloud.com", "me.com", "uol.com.br", "bol.com.br", "terra.com.br", "ig.com.br", "proton.me", "protonmail.com", "adv.oabsp.org.br"]);
const PREFIX = "domain:";
const read = async () => (await db.adminSetting.findMany({ where: { key: { startsWith: PREFIX } } })).map((r) => ({ organizationId: r.key.slice(PREFIX.length), ...(JSON.parse(r.value) as Entry) }));
const save = (organizationId: string, e: Entry) => db.adminSetting.upsert({ where: { key: PREFIX + organizationId }, create: { key: PREFIX + organizationId, value: JSON.stringify(e) }, update: { value: JSON.stringify(e) } });

export async function listDomains(pc: PlatformCtx) {
  await assertPlatform(pc);
  const rows = await read();
  const orgs = await db.organization.findMany({ where: { deletedAt: null }, select: { id: true, name: true }, orderBy: { name: "asc" }, take: 500 });
  return { offices: orgs, rows: rows.map((r) => ({ ...r, office: orgs.find((o) => o.id === r.organizationId)?.name ?? "Escritório removido" })) };
}
export async function addDomain(pc: PlatformCtx, organizationId: string, raw: string) {
  await assertPlatform(pc);
  const domain = raw.trim().toLowerCase().replace(/^@/, "");
  if (!/^(?=.{4,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,}$/.test(domain)) throw new ValidationError("Escreva só o domínio, como escritorio.adv.br.");
  if (PUBLIC_MAIL.has(domain)) throw new ValidationError("Este é um provedor de e-mail aberto a qualquer pessoa.");
  if (!(await db.organization.findFirst({ where: { id: organizationId, deletedAt: null }, select: { id: true } }))) throw new NotFoundError("Escritório não encontrado.");
  if ((await read()).some((r) => r.domain === domain && r.verifiedAt && r.organizationId !== organizationId)) throw new ConflictError("Este domínio já foi conferido por outro escritório.");
  await save(organizationId, { domain, token: `legalos-verificacao=${randomBytes(16).toString("hex")}`, verifiedAt: null });
}
export async function verifyDomain(pc: PlatformCtx, organizationId: string, lookup: (d: string) => Promise<string[][]> = resolveTxt) {
  await assertPlatform(pc);
  const e = (await read()).find((r) => r.organizationId === organizationId);
  if (!e) throw new NotFoundError("Cadastre o domínio primeiro.");
  const records = await lookup(e.domain).catch(() => [] as string[][]);
  if (!records.some((parts) => parts.join("") === e.token)) throw new ValidationError("O registro TXT ainda não apareceu no DNS. Pode levar algumas horas.");
  await save(organizationId, { domain: e.domain, token: e.token, verifiedAt: new Date().toISOString() });
  await audit({ action: "platform.domain_verified", organizationId, userId: pc.userId, resourceType: "organization", resourceId: organizationId, metadata: { domain: e.domain }, meta: pc.meta });
}
export async function removeDomain(pc: PlatformCtx, organizationId: string) {
  await assertPlatform(pc);
  await db.adminSetting.deleteMany({ where: { key: PREFIX + organizationId } });
}
/** Só para quem confirmou o e-mail: senão qualquer um descobriria o escritório digitando um endereço. */
export async function suggestedOffice(userId: string): Promise<string | null> {
  const user = await db.user.findUnique({ where: { id: userId }, select: { email: true, emailVerifiedAt: true, memberships: { select: { organizationId: true } } } });
  if (!user?.emailVerifiedAt) return null;
  const domain = user.email.split("@")[1]?.toLowerCase();
  const found = (await read()).find((r) => r.verifiedAt && r.domain === domain);
  if (!found || user.memberships.some((m) => m.organizationId === found.organizationId)) return null;
  const org = await db.organization.findFirst({ where: { id: found.organizationId, deletedAt: null, suspendedAt: null }, select: { name: true } });
  return org?.name ?? null;
}
