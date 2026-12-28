import { devSkipsMfa } from "@/lib/security/dev-mfa";
import { assertBoxAvailable } from "@/server/box-guard";
import { boxV3PreviewEnabled } from "@/lib/box-v3-preview";
import { createSecureContext } from "node:tls";
import { Prisma } from "@prisma/client";
import { db } from "@/lib/db/client";
import { ConflictError, ForbiddenError, NotFoundError, ValidationError } from "@/lib/permissions/check";
import { decideCertificateUse } from "@/lib/judicial/certificate-policy";
import { certKey, openBytes, parsePfx, pfxForTls, sealBytes } from "@/lib/security/pfx";
import { assertCan, can, type TenantContext } from "@/server/context";
import { audit } from "./audit.service";
import { notify } from "./notification.service";
import { evolutionJudicialLoginEnabled } from "@/lib/evolution-judicial-login";

export const MAX_PFX_BYTES = 100 * 1024;
export const EXPIRY_WARN_DAYS = [30, 7] as const;
const DAY = 24 * 60 * 60 * 1000;

export const vaultAvailable = () => certKey() !== null;

type BoxSurface = "legacy" | "v3" | "portal";
function assertBoxSurface(surface: BoxSurface = "legacy") {
  if (surface === "portal") {
    if (!evolutionJudicialLoginEnabled()) throw new ConflictError("O acesso a certificados para login em tribunais está desativado.");
    return;
  }
  if (surface === "v3") {
    if (!boxV3PreviewEnabled()) throw new ConflictError("A configuração do Box 3.0 está indisponível.");
  } else assertBoxAvailable();
}

/** The preview only permits local vault administration; signing/material access keeps the legacy guard. */
function canManageVault(ctx: TenantContext, surface: BoxSurface): boolean {
  if (surface === "portal") return evolutionJudicialLoginEnabled(ctx.organizationId) && ctx.permissions.has("integrations:manage");
  return surface === "v3" ? boxV3PreviewEnabled() && ctx.permissions.has("certificates:manage") : can(ctx, "certificates:manage");
}

function assertManageVault(ctx: TenantContext, surface: BoxSurface): void {
  if (!canManageVault(ctx, surface)) throw new ForbiddenError();
}

function requireKey(): Buffer {
  const k = certKey();
  if (!k) throw new ConflictError("O cofre de certificados não está configurado neste sistema (falta CERT_ENCRYPTION_KEY).");
  return k;
}

export async function requireMfa(userId: string, surface: BoxSurface = "legacy") {
  assertBoxSurface(surface);
  if (devSkipsMfa()) return;
  const m = await db.userMfa.findUnique({ where: { userId }, select: { enabledAt: true } });
  if (!m?.enabledAt) throw new ConflictError("Ative a verificação em duas etapas em Minha conta para gerenciar certificados digitais.");
}

export type CertStatus = "ACTIVE" | "EXPIRING" | "EXPIRED" | "REVOKED";
export function certStatus(c: { revokedAt: Date | null; notAfter: Date }, now = new Date()): CertStatus {
  if (c.revokedAt) return "REVOKED";
  if (c.notAfter <= now) return "EXPIRED";
  if (c.notAfter.getTime() - now.getTime() <= EXPIRY_WARN_DAYS[0] * DAY) return "EXPIRING";
  return "ACTIVE";
}

const safeSelect = { consultationOnly: true, signingEnabledAt: true, id: true, label: true, ownerUserId: true, subjectCn: true, documentHint: true, issuerCn: true, serialNumber: true, notBefore: true, notAfter: true, createdAt: true, revokedAt: true, lastUsedAt: true } satisfies Prisma.CertificateSelect;

export type CertificateRow = Prisma.CertificateGetPayload<{ select: typeof safeSelect }> & { ownerName: string; status: CertStatus };

/** Lista SEM nenhum material secreto (arquivo e senha nunca saem do banco por aqui). */
export async function listCertificates(ctx: TenantContext, surface: BoxSurface = "legacy"): Promise<CertificateRow[]> {
  assertBoxSurface(surface);
  assertManageVault(ctx, surface);
  const rows = await db.certificate.findMany({ where: { organizationId: ctx.organizationId }, select: { ...safeSelect, owner: { select: { name: true } } }, orderBy: [{ revokedAt: { sort: "asc", nulls: "first" } }, { notAfter: "asc" }] });
  return rows.map(({ owner, ...r }) => ({ ...r, ownerName: owner.name, status: certStatus(r) }));
}

export async function uploadCertificate(ctx: TenantContext, input: { file: Buffer; password: string; label: string; ownerUserId: string }, surface: BoxSurface = "legacy") {
  assertBoxSurface(surface);
  assertManageVault(ctx, surface);
  const key = requireKey();
  await requireMfa(ctx.userId, surface);
  const label = input.label.trim();
  if (!label || label.length > 120) throw new ValidationError("Informe um nome de até 120 caracteres.", { label: ["Nome obrigatório (até 120 caracteres)."] });
  if (!input.password) throw new ValidationError("Informe a senha do certificado.", { password: ["Senha obrigatória."] });
  if (input.file.length === 0 || input.file.length > MAX_PFX_BYTES) throw new ValidationError("Arquivo inválido (máximo de 100 KB).", { file: ["Arquivo inválido."] });
  const owner = await db.membership.findFirst({ where: { organizationId: ctx.organizationId, userId: input.ownerUserId, status: "ACTIVE" }, select: { id: true } });
  if (!owner) throw new ValidationError("O titular precisa ser um membro ativo do escritório.", { ownerUserId: ["Titular inválido."] });

  const info = parsePfx(input.file, input.password);
  const now = new Date();
  if (info.notAfter <= now) throw new ValidationError("Este certificado já está vencido.", { file: ["Certificado vencido."] });
  if (info.notBefore > now) throw new ValidationError("Este certificado ainda não é válido (data de início no futuro).", { file: ["Certificado ainda não vigente."] });

  try {
    const c = await db.certificate.create({
      data: {
        organizationId: ctx.organizationId,
        consultationOnly: true,
        ownerUserId: input.ownerUserId,
        label,
        subjectCn: info.subjectCn,
        documentHint: info.documentHint,
        issuerCn: info.issuerCn,
        serialNumber: info.serialNumber,
        fingerprintSha256: info.fingerprintSha256,
        notBefore: info.notBefore,
        notAfter: info.notAfter,
        pfxEnc: sealBytes(input.file, key),
        passEnc: sealBytes(Buffer.from(input.password, "utf8"), key),
        createdById: ctx.userId,
      },
      select: { id: true },
    });
    await audit({ action: "certificate.upload", organizationId: ctx.organizationId, userId: ctx.userId, resourceType: "certificate", resourceId: c.id, metadata: { consultationOnly: true, fingerprint: info.fingerprintSha256.slice(0, 16), notAfter: info.notAfter.toISOString(), ownerUserId: input.ownerUserId }, meta: ctx.meta });
    return c;
  } catch (err) {
    if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002") throw new ConflictError("Este certificado já está cadastrado neste escritório.");
    throw err;
  }
}

/** Revoga e APAGA o material cifrado (irreversível: para voltar a usar, envie o certificado de novo). */
export async function revokeCertificate(ctx: TenantContext, id: string, surface: BoxSurface = "legacy") {
  assertBoxSurface(surface);
  assertManageVault(ctx, surface);
  await requireMfa(ctx.userId, surface);
  const res = await db.certificate.updateMany({ where: { id, organizationId: ctx.organizationId, revokedAt: null }, data: { revokedAt: new Date(), revokedById: ctx.userId, pfxEnc: "", passEnc: "" } });
  if (res.count !== 1) throw new NotFoundError("Certificado não encontrado ou já revogado.");
  await audit({ action: "certificate.revoke", organizationId: ctx.organizationId, userId: ctx.userId, resourceType: "certificate", resourceId: id, meta: ctx.meta });
}

export async function listCertificateUsage(ctx: TenantContext, id: string, take = 50) {
  assertBoxAvailable();
  assertCan(ctx, "certificates:manage");
  const c = await db.certificate.findFirst({ where: { id, organizationId: ctx.organizationId }, select: { id: true } });
  if (!c) throw new NotFoundError("Certificado não encontrado.");
  return db.certificateUsage.findMany({ where: { certificateId: id, organizationId: ctx.organizationId }, orderBy: { createdAt: "desc" }, take: Math.min(take, 200) });
}

/* ---------- usuários autorizados (3.0-F9) ---------- */
export async function listAuthorizedUsers(ctx: TenantContext, certificateId: string, surface: BoxSurface = "legacy") {
  assertBoxSurface(surface);
  assertManageVault(ctx, surface);
  const c = await db.certificate.findFirst({ where: { id: certificateId, organizationId: ctx.organizationId }, select: { id: true } });
  if (!c) throw new NotFoundError("Certificado não encontrado.");
  const rows = await db.certificateAuthorizedUser.findMany({ where: { certificateId, organizationId: ctx.organizationId }, orderBy: { createdAt: "asc" } });
  const users = rows.length ? await db.user.findMany({ where: { id: { in: rows.map((r) => r.userId) } }, select: { id: true, name: true } }) : [];
  return rows.map((r) => ({ userId: r.userId, name: users.find((u) => u.id === r.userId)?.name ?? "Usuário removido", createdAt: r.createdAt, canSign: r.canSign }));
}

export async function authorizeCertificateUser(ctx: TenantContext, certificateId: string, userId: string, surface: BoxSurface = "legacy") {
  assertBoxSurface(surface);
  assertManageVault(ctx, surface);
  await requireMfa(ctx.userId, surface);
  const c = await db.certificate.findFirst({ where: { id: certificateId, organizationId: ctx.organizationId, revokedAt: null }, select: { id: true, ownerUserId: true } });
  if (!c) throw new NotFoundError("Certificado não encontrado ou revogado.");
  if (c.ownerUserId === userId) throw new ValidationError("O titular já pode usar o certificado.", { userId: ["O titular já tem acesso."] });
  const m = await db.membership.findFirst({ where: { organizationId: ctx.organizationId, userId, status: "ACTIVE", role: { key: { not: "CLIENT" } } }, select: { userId: true } });
  if (!m) throw new ValidationError("Escolha um membro ativo da equipe.", { userId: ["Membro não encontrado."] });
  await db.certificateAuthorizedUser.upsert({
    where: { certificateId_userId: { certificateId, userId } },
    create: { certificateId, userId, organizationId: ctx.organizationId, createdById: ctx.userId },
    update: {},
  });
  await audit({ action: "certificate.authorize", organizationId: ctx.organizationId, userId: ctx.userId, resourceType: "certificate", resourceId: certificateId, metadata: { target: userId }, meta: ctx.meta });
}

export async function unauthorizeCertificateUser(ctx: TenantContext, certificateId: string, userId: string, surface: BoxSurface = "legacy") {
  assertBoxSurface(surface);
  assertManageVault(ctx, surface);
  await requireMfa(ctx.userId, surface);
  const res = await db.certificateAuthorizedUser.deleteMany({ where: { certificateId, userId, organizationId: ctx.organizationId } });
  if (res.count !== 1) throw new NotFoundError("Autorização não encontrada.");
  await audit({ action: "certificate.unauthorize", organizationId: ctx.organizationId, userId: ctx.userId, resourceType: "certificate", resourceId: certificateId, metadata: { target: userId }, meta: ctx.meta });
}

export type CertificateMaterial = { pfx: Buffer; passphrase: string; subjectCn: string; certificateId: string };

/**
 * USO INTERNO do motor de tribunais (worker): entrega o material decifrado SOMENTE em memória e registra o uso.
 * Permitido ao titular do certificado ou a quem tem `certificates:manage`; recusa revogado/vencido.
 * Nenhuma tela, rota ou API devolve este material.
 */
async function enforceCertificatePurpose(ctx: TenantContext, certificate: { id: string; consultationOnly: boolean; ownerUserId: string }, purpose: string) {
  // Ponto ÚNICO de decisão: consultar e assinar são poderes independentes (veja certificate-policy.ts).
  const grant = certificate.consultationOnly || certificate.ownerUserId === ctx.userId ? null : await db.certificateAuthorizedUser.findUnique({ where: { certificateId_userId: { certificateId: certificate.id, userId: ctx.userId } }, select: { canSign: true } });
  const decision = decideCertificateUse({ purpose, consultationOnly: certificate.consultationOnly, isOwner: certificate.ownerUserId === ctx.userId, authorizedCanSign: grant ? grant.canSign : null, hasSignPermission: can(ctx, "certificates:sign") });
  if (decision.allowed) return;
  await audit({ action: "certificate.use_blocked", organizationId: ctx.organizationId, userId: ctx.userId, resourceType: "certificate", resourceId: certificate.id, metadata: { purpose, reason: decision.code, consultationOnly: certificate.consultationOnly }, meta: ctx.meta });
  throw new ConflictError(decision.message);
}
/** Called before reserving/submitting a petition, also when invoking the adapter directly. */
export async function assertCertificatePurpose(ctx: TenantContext, id: string, purpose: string) {
  assertBoxAvailable();
  await assertCertificateUsable(ctx, id);
  const certificate = await db.certificate.findFirstOrThrow({ where: { id, organizationId: ctx.organizationId }, select: { id: true, consultationOnly: true, ownerUserId: true } });
  await enforceCertificatePurpose(ctx, certificate, purpose.trim().slice(0, 120));
}

export async function getCertificateMaterial(ctx: TenantContext, id: string, purpose: string, caseId?: string | null, surface: BoxSurface = "legacy"): Promise<CertificateMaterial> {
  assertBoxSurface(surface);
  const key = requireKey();
  const c = await db.certificate.findFirst({ where: { id, organizationId: ctx.organizationId } });
  if (!c) throw new NotFoundError("Certificado não encontrado.");
  if (c.ownerUserId !== ctx.userId && !(surface !== "portal" && can(ctx, "certificates:manage"))) {
    const auth = await db.certificateAuthorizedUser.findUnique({ where: { certificateId_userId: { certificateId: id, userId: ctx.userId } }, select: { userId: true } });
    if (!auth) throw new NotFoundError("Certificado não encontrado.");
  }
  if (c.revokedAt) throw new ConflictError("Este certificado foi revogado.");
  if (c.notAfter <= new Date()) throw new ConflictError("Este certificado está vencido.");
  const cleanPurpose = purpose.trim().slice(0, 120);
  if (!cleanPurpose) throw new ValidationError("Informe a finalidade do uso.");
  await enforceCertificatePurpose(ctx, { id: c.id, consultationOnly: c.consultationOnly, ownerUserId: c.ownerUserId }, cleanPurpose);
  await db.$transaction([
    db.certificateUsage.create({ data: { organizationId: ctx.organizationId, certificateId: id, userId: ctx.userId, purpose: cleanPurpose, caseId: caseId ?? null } }),
    db.certificate.update({ where: { id }, data: { lastUsedAt: new Date() } }),
  ]);
  await audit({ action: "certificate.use", organizationId: ctx.organizationId, userId: ctx.userId, resourceType: "certificate", resourceId: id, metadata: { purpose: cleanPurpose }, meta: ctx.meta });
  return { pfx: openBytes(c.pfxEnc, key), passphrase: openBytes(c.passEnc, key).toString("utf8"), subjectCn: c.subjectCn, certificateId: id };
}

/** Certificados que ESTA pessoa pode usar agora (titular, autorizada ou administradora do cofre). Só id e nome. */
export async function listUsableCertificates(ctx: TenantContext, surface: BoxSurface = "legacy"): Promise<{ id: string; label: string }[]> {
  assertBoxSurface(surface);
  const now = new Date();
  const manage = surface === "portal" ? false : canManageVault(ctx, surface);
  const authIds = manage ? [] : (await db.certificateAuthorizedUser.findMany({ where: { userId: ctx.userId, organizationId: ctx.organizationId }, select: { certificateId: true } })).map((a) => a.certificateId);
  return db.certificate.findMany({
    where: { organizationId: ctx.organizationId, revokedAt: null, notAfter: { gt: now }, ...(manage ? {} : { OR: [{ ownerUserId: ctx.userId }, { id: { in: authIds } }] }) },
    select: { id: true, label: true },
    orderBy: { label: "asc" },
  });
}

/** Confere (sem registrar uso nem abrir o segredo) se este usuário pode usar o certificado agora: titular, administrador do cofre ou autorizado; vigente e não revogado. */
export async function assertCertificateUsable(ctx: TenantContext, id: string, surface: BoxSurface = "legacy"): Promise<void> {
  assertBoxSurface(surface);
  const c = await db.certificate.findFirst({ where: { id, organizationId: ctx.organizationId }, select: { ownerUserId: true, revokedAt: true, notAfter: true } });
  if (!c) throw new NotFoundError("Certificado não encontrado.");
  if (c.ownerUserId !== ctx.userId && !(surface !== "portal" && canManageVault(ctx, surface))) {
    const auth = await db.certificateAuthorizedUser.findUnique({ where: { certificateId_userId: { certificateId: id, userId: ctx.userId } }, select: { userId: true } });
    if (!auth) throw new NotFoundError("Certificado não encontrado.");
  }
  if (c.revokedAt) throw new ConflictError("Este certificado foi revogado.");
  if (c.notAfter <= new Date()) throw new ConflictError("Este certificado está vencido.");
}

export type CertificateExpiryWarning = { organizationId: string; userId: string; title: string; body: string; dedupeKey: string };

/**
 * Avisa titular e administradores do cofre quando faltam 30 e 7 dias e quando vence (0 dias, só se era usado em tribunal). Idempotente.
 * Não depende do Box: o certificado também é usado no login dos tribunais. `onCreated` recebe só os avisos novos.
 */
export async function runCertificateExpiryCheck(organizationId?: string, now = new Date(), onCreated?: (w: CertificateExpiryWarning) => Promise<void>): Promise<number> {
  const horizon = new Date(now.getTime() + EXPIRY_WARN_DAYS[0] * DAY);
  // vencido há mais de 30 dias ou vencido sem uso em tribunal é certificado abandonado: não avisa
  const relevant = [{ notAfter: { gt: now } }, { notAfter: { gt: new Date(now.getTime() - EXPIRY_WARN_DAYS[0] * DAY) }, OR: [{ portalAccesses: { some: {} } }, { portalIdentities: { some: {} } }] }];
  const certs = await db.certificate.findMany({ where: { revokedAt: null, notAfter: { lte: horizon }, OR: relevant, ...(organizationId ? { organizationId } : {}) }, select: { id: true, label: true, organizationId: true, ownerUserId: true, notAfter: true } });
  let created = 0;
  for (const c of certs) {
    const left = c.notAfter.getTime() - now.getTime();
    const tier = left <= 0 ? "expired" : left <= EXPIRY_WARN_DAYS[1] * DAY ? "7" : "30";
    const admins = await db.membership.findMany({ where: { organizationId: c.organizationId, status: "ACTIVE", role: { permissions: { has: "certificates:manage" } } }, select: { userId: true } });
    const recipients = [...new Set([c.ownerUserId, ...admins.map((a) => a.userId)])];
    const when = tier === "expired" ? "VENCEU" : `vence em ${Math.max(1, Math.ceil(left / DAY))} dia(s)`;
    for (const userId of recipients) {
      const w = { organizationId: c.organizationId, userId, title: `Certificado digital "${c.label}" ${when}`, body: "Envie o certificado renovado em Fontes e conexões para não interromper as buscas nos tribunais.", dedupeKey: `cert-expiry:${c.id}:${tier}` };
      // o link antigo (/certificados) é do Box desligado: o aviso era descartado em silêncio
      const n = await notify({ ...w, kind: "CERTIFICATE_EXPIRY", link: "/escritorio/juridico/fontes?aba=acessos" });
      if (n) await onCreated?.(w);
      created += n;
    }
  }
  return created;
}

/**
 * Volta o certificado para SOMENTE CONSULTA e retira o poder de assinar de todos os autorizados.
 * É a trava de segurança: quem administra o cofre pode acionar a qualquer momento; liberar de novo exige o ato explícito abaixo.
 */
export async function restrictCertificateToConsultation(ctx: TenantContext, id: string) {
  assertBoxAvailable();
  assertCan(ctx, "certificates:manage"); await requireMfa(ctx.userId);
  const changed = await db.$transaction(async (tx) => {
    const r = await tx.certificate.updateMany({ where: { id, organizationId: ctx.organizationId, revokedAt: null }, data: { consultationOnly: true, signingEnabledAt: null, signingEnabledById: null } });
    if (r.count) await tx.certificateAuthorizedUser.updateMany({ where: { certificateId: id, organizationId: ctx.organizationId }, data: { canSign: false } });
    return r.count;
  });
  if (!changed) throw new NotFoundError("Certificado não encontrado.");
  await audit({ action: "certificate.restrict_consultation", organizationId: ctx.organizationId, userId: ctx.userId, resourceType: "certificate", resourceId: id, meta: ctx.meta });
}

/**
 * Libera o certificado para ASSINAR e PROTOCOLAR (ato explícito, separado da consulta). Exige: permissão de administrar o cofre E de
 * assinar, verificação em duas etapas, certificado vigente e a digitação do nome do certificado. Fica registrado em auditoria.
 * Liberar não envia nada ao tribunal: cada protocolo ainda passa pela aprovação, pela confirmação do número do processo e pela homologação do conector.
 */
export async function enableCertificateSigning(ctx: TenantContext, id: string, confirmLabel: string) {
  assertBoxAvailable();
  assertCan(ctx, "certificates:manage");
  assertCan(ctx, "certificates:sign");
  await requireMfa(ctx.userId);
  const c = await db.certificate.findFirst({ where: { id, organizationId: ctx.organizationId }, select: { id: true, label: true, revokedAt: true, notAfter: true, consultationOnly: true, signingEnabledAt: true } });
  if (!c) throw new NotFoundError("Certificado não encontrado.");
  if (c.revokedAt) throw new ConflictError("Este certificado foi revogado.");
  if (c.notAfter <= new Date()) throw new ConflictError("Este certificado está vencido.");
  if (!c.consultationOnly && c.signingEnabledAt) throw new ConflictError("Este certificado já está liberado para assinatura e protocolo.");
  if (confirmLabel.trim() !== c.label) throw new ValidationError("Digite o nome do certificado para confirmar a liberação.", { confirm: ["O nome digitado não confere com o do certificado."] });
  const res = await db.certificate.updateMany({ where: { id, organizationId: ctx.organizationId, revokedAt: null, OR: [{ consultationOnly: true }, { signingEnabledAt: null }] }, data: { consultationOnly: false, signingEnabledAt: new Date(), signingEnabledById: ctx.userId } });
  if (res.count !== 1) throw new ConflictError("O certificado mudou de situação. Recarregue a página.");
  await audit({ action: "certificate.enable_signing", organizationId: ctx.organizationId, userId: ctx.userId, resourceType: "certificate", resourceId: id, metadata: { label: c.label }, meta: ctx.meta });
}

/** Dá ou retira de uma pessoa JÁ autorizada o poder de assinar/protocolar com o certificado (a consulta não muda). */
export async function setCertificateSigner(ctx: TenantContext, certificateId: string, userId: string, canSign: boolean) {
  assertBoxAvailable();
  assertCan(ctx, "certificates:manage");
  assertCan(ctx, "certificates:sign");
  await requireMfa(ctx.userId);
  const c = await db.certificate.findFirst({ where: { id: certificateId, organizationId: ctx.organizationId, revokedAt: null }, select: { id: true, consultationOnly: true } });
  if (!c) throw new NotFoundError("Certificado não encontrado ou revogado.");
  if (canSign) {
    if (c.consultationOnly) throw new ConflictError("Libere o certificado para assinatura antes de autorizar alguém a assinar com ele.");
    const m = await db.membership.findFirst({ where: { organizationId: ctx.organizationId, userId, status: "ACTIVE", role: { permissions: { has: "certificates:sign" } } }, select: { userId: true } });
    if (!m) throw new ValidationError("Essa pessoa não tem, no perfil, a permissão de assinar e protocolar com certificado.", { userId: ["Perfil sem permissão de assinar."] });
  }
  const res = await db.certificateAuthorizedUser.updateMany({ where: { certificateId, userId, organizationId: ctx.organizationId }, data: { canSign } });
  if (res.count !== 1) throw new NotFoundError("Autorização não encontrada. Autorize a pessoa a usar o certificado primeiro.");
  await audit({ action: canSign ? "certificate.signer_grant" : "certificate.signer_revoke", organizationId: ctx.organizationId, userId: ctx.userId, resourceType: "certificate", resourceId: certificateId, metadata: { target: userId }, meta: ctx.meta });
}

/** Local crypto validation only: no network, no login, no protocol and no change to the stored certificate. */
export async function testCertificateTls(ctx: TenantContext, id: string) {
  assertBoxAvailable();
  const material = await getCertificateMaterial(ctx, id, "local:tls-check");
  try { createSecureContext({ pfx: pfxForTls(material.pfx, material.passphrase), passphrase: material.passphrase }); }
  catch { throw new ValidationError("O certificado não pôde ser preparado para TLS. Confira o arquivo e a senha ou refaça a exportação A1."); }
  return { compatible: true, message: "Certificado preparado para TLS com sucesso. Teste local: não acessou tribunal, não validou credenciais e não alterou processos." };
}
