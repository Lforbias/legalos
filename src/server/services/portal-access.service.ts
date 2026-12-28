import { isKzTarget } from "@/lib/robots/pje/kz-api";
import { assertBoxAvailable } from "@/server/box-guard";
import {
  assertEvolutionJudicialLoginEnabled, evolutionJudicialLoginEnabled,
  EVOLUTION_EPROC_JOB_ORIGIN,
  EVOLUTION_EPROC_SYSTEM,
  ESAJ_SYSTEM,
  ESAJ_TARGET_KEY,
  ESAJ_TARGET_LABEL,
  ESAJ_JOB_TTL_MS,
  ESAJ_JOB_EXPIRED,
  EVOLUTION_ESAJ_JOB_ORIGIN,
  EVOLUTION_PJE_JOB_ORIGIN,
} from "@/lib/evolution-judicial-login";
import { z } from "zod";
import { db } from "@/lib/db/client";
import { ConflictError, NotFoundError, ValidationError } from "@/lib/permissions/check";
import { parseCourtOtpSecret } from "@/lib/pje/otp";
import { PJE_TARGETS, getPjeTarget } from "@/lib/robots/pje/targets";
import { REGIONAL_CONNECTOR_COURTS } from "@/lib/judicial/court-catalog";
import { EPROC_PORTAL_TARGETS, getEprocPortalTarget } from "@/lib/robots/eproc/targets";
import { certKey, openBytes, sealBytes } from "@/lib/security/pfx";
import { assertCertificateUsable, revokeCertificate } from "@/server/services/certificate.service";
import { isValidCnpj, isValidCpf, onlyDigits } from "@/lib/validation/br-documents";
import { assertCan, can, type TenantContext } from "@/server/context";
import { audit } from "./audit.service";

/**
 * Acesso do usuário aos portais regionais para o robô (certificado A1 + chave TOTP obrigatória).
 * Uma linha por usuário e tribunal/grau. O segredo (senha e chave do 2º fator) é cifrado com a mesma chave do cofre,
 * nunca volta para tela ou API e só é aberto pelo worker na hora de usar. O dono vê e remove só os próprios acessos.
 */
export type PortalSecret = { document: string; password: string; otpSecret: string | null };

const MIN_RETEST_MS = 60_000;
const MAX_TARGETS = 20;
export type PortalAccessSurface = "legacy" | "evolution" | "evolution-eproc";

function assertPortalSurface(surface: PortalAccessSurface) {
  if (surface !== "legacy") assertEvolutionJudicialLoginEnabled();
  else assertBoxAvailable();
}

function assertPortalPermission(ctx: TenantContext, surface: PortalAccessSurface) {
  assertCan(ctx, surface !== "legacy" ? "integrations:manage" : "cases:read");
  if (surface !== "legacy" && !evolutionJudicialLoginEnabled(ctx.organizationId)) throw new ConflictError("O acesso privado aos portais judiciais não está liberado para este escritório.");
}

function requireKey(): Buffer {
  const k = certKey();
  if (!k) throw new ConflictError("O cofre não está configurado neste sistema (falta CERT_ENCRYPTION_KEY).");
  return k;
}

async function requireOwnMfa(userId: string) {
  const m = await db.userMfa.findUnique({ where: { userId }, select: { enabledAt: true } });
  if (!m?.enabledAt) throw new ConflictError("Para guardar credenciais de tribunal, ative a verificação em duas etapas do LegalOS em Minha conta.");
}

const hint = (doc: string) => (doc.length === 11 ? `CPF final ${doc.slice(-2)}` : `CNPJ final ${doc.slice(-4)}`);

export const connectPjeSchema = z.object({
  targets: z.array(z.string().max(40)).min(1, "Escolha pelo menos um tribunal.").max(MAX_TARGETS),
  document: z.string().trim().max(20).optional(),
  password: z.string().max(200).optional(),
  certificateId: z.uuid().optional(),
  /** Chave Base32 ou endereço otpauth lido do QR Code do 2º fator. Obrigatória no eproc; no PJe por certificado, só se a conta tiver 2º fator. */
  otp: z.string().trim().max(2048).optional(),
}).strict();

export type PortalAccessRow = {
  id: string;
  system: string;
  target: string;
  targetLabel: string;
  authMethod: string;
  enabled: boolean;
  status: string;
  statusMessage: string | null;
  statusAt: Date | null;
  lastLoginAt: Date | null;
  lastSyncAt: Date | null;
  documentHint: string;
  hasOtp: boolean;
  hasCertificate: boolean;
  lastJob: { status: string; message: string | null; finishedAt: Date | null; createdAt: Date; summary: unknown } | null;
};

export function pjeTargetOptions(surface: PortalAccessSurface = "legacy") {
  const targets = surface === "evolution" ? PJE_TARGETS.filter(isRegionalPjeTarget) : surface === "evolution-eproc" ? [] : PJE_TARGETS;
  return targets.map((t) => ({ key: t.key, label: t.label }));
}

export function isRegionalPjeTarget(target: (typeof PJE_TARGETS)[number]): boolean {
  const courtCode = target.key.split("-")[0]?.toUpperCase();
  return REGIONAL_CONNECTOR_COURTS.some((court) => court.code === courtCode);
}

export async function listMyPortalAccesses(ctx: TenantContext, surface: PortalAccessSurface = "legacy"): Promise<PortalAccessRow[]> {
  assertPortalSurface(surface);
  assertPortalPermission(ctx, surface);
  const rows = await db.portalAccess.findMany({
    where: {
      organizationId: ctx.organizationId,
      userId: ctx.userId,
      ...(surface === "evolution" ? { system: "pje", target: { in: PJE_TARGETS.filter(isRegionalPjeTarget).map((t) => t.key) } } : {}),
      ...(surface === "evolution-eproc" ? { system: EVOLUTION_EPROC_SYSTEM, target: { in: EPROC_PORTAL_TARGETS.map((t) => t.key) } } : {}),
    },
    orderBy: [{ system: "asc" }, { target: "asc" }],
    include: { jobs: { orderBy: { createdAt: "desc" }, take: 1 }, identity: true },
  });
  const key = rows.length ? requireKey() : null;
  return rows.map((r) => {
    let secret: PortalSecret | null = null;
    try {
      secret = JSON.parse(openBytes(effectiveCredential(r).secretEnc, key!).toString("utf8")) as PortalSecret;
    } catch {
      secret = null;
    }
    const j = r.jobs[0];
    return {
      id: r.id,
      system: r.system,
      target: r.target,
      targetLabel: surface === "evolution-eproc" ? getEprocPortalTarget(r.target)?.label ?? r.target : getPjeTarget(r.target)?.label ?? r.target,
      authMethod: r.authMethod,
      enabled: r.enabled,
      status: r.status,
      statusMessage: r.statusMessage,
      statusAt: r.statusAt,
      lastLoginAt: r.lastLoginAt,
      lastSyncAt: r.lastSyncAt,
      documentHint: secret?.document ? (surface === "evolution-eproc" ? "Usuário eproc cadastrado" : hint(secret.document)) : "—",
      hasOtp: Boolean(secret?.otpSecret),
      hasCertificate: Boolean(effectiveCredential(r).certificateId),
      lastJob: j ? { status: j.status, message: j.message, finishedAt: j.finishedAt, createdAt: j.createdAt, summary: j.summary } : null,
    };
  });
}

type JobKind = "LOGIN_TEST" | "SYNC_NOTICES" | "SYNC_PORTFOLIO";

/**
 * Enfileira (sem duplicar). Um trabalho que já esperava na fila é remarcado para agora (mais `delayMs`). Com `fresh`, o que está
 * rodando não conta: ele começou com os dados antigos (a fila nunca roda dois do mesmo acesso ao mesmo tempo).
 */
async function enqueue(organizationId: string, accessId: string, kind: JobKind, origin?: string, opts: { fresh?: boolean; delayMs?: number } = {}) {
  const open = await db.robotJob.findFirst({
    where: {
      accessId,
      kind,
      status: { in: opts.fresh ? ["QUEUED"] : ["QUEUED", "RUNNING"] },
      ...(origin ? { summary: { path: ["origin"], equals: origin } } : {}),
    },
    select: { id: true, status: true },
  });
  if (open) {
    if (open.status === "QUEUED") await db.robotJob.updateMany({ where: { id: open.id, status: "QUEUED" }, data: { runAfter: new Date(Date.now() + (opts.delayMs ?? 0)), attempts: 0 } });
    return open.id;
  }
  const terminalEvents = [{ at: new Date().toISOString(), level: "INFO", message: "Login solicitado; aguardando o robô do tribunal." }];
  const job = await db.robotJob.create({ data: { organizationId, accessId, kind, runAfter: new Date(Date.now() + (opts.delayMs ?? 0)), summary: { ...(origin ? { origin } : {}), terminalEvents } }, select: { id: true } });
  return job.id;
}

/** Zera as falhas e a espera: vale sempre que a pessoa salva a credencial ou pede um teste. */
const CLEAN_SLATE = { failureCount: 0, nextAttemptAt: null } as const;
/** Intervalo entre os testes dos outros tribunais: não repete o mesmo código de 2º fator nem insiste em vários de uma vez. */
const RETEST_SPACING_MS = 2 * 60_000;

type UnlockRow = { id: string; system: string; target: string; authMethod: string; enabled: boolean };

/** Credencial nova ou corrigida: apaga a sessão antiga, limpa o erro e testa de novo cada acesso ligado. */
async function unlockAccesses(organizationId: string, rows: UnlockRow[], surface: PortalAccessSurface) {
  if (!rows.length) return;
  await db.portalSession.deleteMany({ where: { accessId: { in: rows.map((r) => r.id) } } });
  let queued = 0;
  for (const r of rows) {
    const pje = getPjeTarget(r.target);
    // null = esta tela não tem como testar o acesso (fica aguardando o teste manual)
    const origin = r.system === EVOLUTION_EPROC_SYSTEM ? EVOLUTION_EPROC_JOB_ORIGIN
      : r.system === ESAJ_SYSTEM ? (r.authMethod === "CERTIFICATE" ? EVOLUTION_ESAJ_JOB_ORIGIN : null)
      : surface === "legacy" ? undefined : pje && isRegionalPjeTarget(pje) ? EVOLUTION_PJE_JOB_ORIGIN : null;
    const test = r.enabled && origin !== null;
    await db.portalAccess.update({ where: { id: r.id }, data: { ...CLEAN_SLATE, status: test ? "CONNECTING" : "PENDING", statusMessage: test ? "Dados atualizados; na fila para um novo teste de login." : "Dados atualizados. Teste o acesso para confirmar.", statusAt: new Date() } });
    if (test) await enqueue(organizationId, r.id, "LOGIN_TEST", origin ?? undefined, { fresh: true, delayMs: ++queued * RETEST_SPACING_MS });
  }
}

/**
 * Certificado renovado: substitui o anterior DO MESMO TITULAR (revogado ou com validade menor) em todos os acessos da
 * pessoa. Certificado de outro titular usado em outro tribunal não é tocado.
 */
async function replaceRenewedCertificate(ctx: TenantContext, certificateId: string, surface: PortalAccessSurface) {
  const next = await db.certificate.findFirst({ where: { id: certificateId, organizationId: ctx.organizationId }, select: { subjectCn: true, notAfter: true } });
  if (!next) return;
  const old = (await db.certificate.findMany({ where: { organizationId: ctx.organizationId, id: { not: certificateId }, subjectCn: next.subjectCn, OR: [{ revokedAt: { not: null } }, { notAfter: { lte: next.notAfter } }] }, select: { id: true } })).map((c) => c.id);
  if (!old.length) return;
  const mine = { organizationId: ctx.organizationId, userId: ctx.userId };
  const identities = (await db.portalIdentity.findMany({ where: { ...mine, certificateId: { in: old } }, select: { id: true } })).map((i) => i.id);
  const rows = await db.portalAccess.findMany({ where: { ...mine, OR: [{ certificateId: { in: old } }, { identityId: { in: identities } }] }, select: { id: true, system: true, target: true, authMethod: true, enabled: true }, orderBy: { target: "asc" } });
  await db.portalIdentity.updateMany({ where: { id: { in: identities } }, data: { certificateId, ssoCookiesEnc: null, ssoExpiresAt: null } });
  await db.portalAccess.updateMany({ where: { id: { in: rows.map((r) => r.id) } }, data: { certificateId } });
  await unlockAccesses(ctx.organizationId, rows, surface);
}

/** Certificado revogado: nenhuma sessão aberta com ele pode continuar sendo usada. */
export async function forgetCertificateSessions(organizationId: string, certificateId: string) {
  const ids = (await db.portalAccess.findMany({ where: { organizationId, OR: [{ certificateId }, { identity: { certificateId } }] }, select: { id: true } })).map((a) => a.id);
  await db.portalIdentity.updateMany({ where: { organizationId, certificateId }, data: { ssoCookiesEnc: null, ssoExpiresAt: null } });
  if (!ids.length) return;
  await db.portalSession.deleteMany({ where: { accessId: { in: ids } } });
  const message = "O certificado deste acesso foi revogado. Atualize o acesso com um certificado válido.";
  await db.robotJob.updateMany({ where: { accessId: { in: ids }, status: "QUEUED" }, data: { status: "FAILED", message, finishedAt: new Date() } });
  await db.portalAccess.updateMany({ where: { id: { in: ids } }, data: { ...CLEAN_SLATE, status: "NEEDS_ACTION", statusMessage: message, statusAt: new Date() } });
}

/** Revogação pela tela dos portais (o cofre antigo está desativado). */
export async function revokePortalCertificate(ctx: TenantContext, certificateId: string) {
  await revokeCertificate(ctx, certificateId, "portal");
  await forgetCertificateSessions(ctx.organizationId, certificateId);
}

/** Cadastra o certificado e o segredo TOTP e enfileira o teste do primeiro destino. */
export async function connectPje(ctx: TenantContext, raw: unknown, surface: PortalAccessSurface = "legacy") {
  assertPortalSurface(surface);
  assertPortalPermission(ctx, surface);
  const input = connectPjeSchema.parse(raw);
  const certificatePilot = surface !== "legacy";
  if (certificatePilot && !input.certificateId) throw new ValidationError("Selecione um certificado digital válido.", { certificateId: ["O certificado é obrigatório neste acesso."] });
  if (!input.certificateId && !input.password) throw new ValidationError("Informe a senha ou selecione um certificado.", { password: ["A senha é obrigatória quando não há certificado."] });
  const key = requireKey();
  await requireOwnMfa(ctx.userId);
  if (input.certificateId) await assertCertificateUsable(ctx, input.certificateId, certificatePilot ? "portal" : "legacy");
  const targets = [...new Set(input.targets)];
  if (surface === "evolution" && (targets.length !== 1 || !PJE_TARGETS.some((t) => t.key === targets[0] && isRegionalPjeTarget(t)))) {
    throw new ValidationError("Escolha um destino PJe do Sul ou Sudeste.", { targets: ["Este conector só atende Justiça Estadual, Federal e do Trabalho no Sul e Sudeste."] });
  }
  const unknown = targets.filter((t) => !getPjeTarget(t));
  if (unknown.length) throw new ValidationError("Tribunal inválido.", { targets: ["Escolha tribunais da lista."] });
  const document = onlyDigits(input.document ?? "");
  if (!document && !input.certificateId) throw new ValidationError("Informe o CPF/CNPJ do login do PJe.", { document: ["CPF/CNPJ obrigatório sem certificado."] });
  if (document && !(document.length === 11 ? isValidCpf(document) : document.length === 14 ? isValidCnpj(document) : false)) throw new ValidationError("CPF/CNPJ inválido.", { document: ["Confira o CPF/CNPJ do certificado."] });
  const otpSecret = input.otp ? parseCourtOtpSecret(input.otp) : null;
  const secretEnc = sealBytes(Buffer.from(JSON.stringify({ document, password: input.password ?? "", otpSecret } satisfies PortalSecret), "utf8"), key);
  const authMethod = input.certificateId ? "CERTIFICATE" : "PASSWORD_OTP";
  const identity = await db.portalIdentity.upsert({
    where: { organizationId_userId_family: { organizationId: ctx.organizationId, userId: ctx.userId, family: PJE_FAMILY } },
    create: { organizationId: ctx.organizationId, userId: ctx.userId, family: PJE_FAMILY, authMethod, certificateId: input.certificateId ?? null, secretEnc },
    update: { authMethod, certificateId: input.certificateId ?? null, secretEnc },
    select: { id: true },
  });
  // O que já existia antes deste cadastro (PJe e e-SAJ) é destravado e testado de novo com os dados novos.
  const before = await db.portalAccess.findMany({ where: { organizationId: ctx.organizationId, userId: ctx.userId, OR: [{ system: "pje" }, { identityId: identity.id }] }, select: { id: true, system: true, target: true, enabled: true }, orderBy: { target: "asc" } });
  if (input.certificateId) await db.portalAccess.updateMany({ where: { organizationId: ctx.organizationId, userId: ctx.userId, system: ESAJ_SYSTEM, identityId: identity.id }, data: { authMethod, certificateId: input.certificateId, secretEnc } });
  // Os outros PJe deste advogado passam a usar a credencial atualizada (o 2º fator do PJe é um só para todos).
  await db.portalAccess.updateMany({ where: { organizationId: ctx.organizationId, userId: ctx.userId, system: "pje" }, data: { identityId: identity.id, authMethod, certificateId: input.certificateId ?? null, secretEnc } });
  const ids: string[] = [];
  for (const target of targets) {
    const data = { ...CLEAN_SLATE, identityId: identity.id, authMethod, certificateId: input.certificateId ?? null, secretEnc, enabled: true, status: "PENDING", statusMessage: certificatePilot ? "Aguardando o primeiro teste de login por certificado." : "Aguardando o primeiro teste de login.", statusAt: new Date() };
    const row = await db.portalAccess.upsert({
      where: { organizationId_userId_system_target: { organizationId: ctx.organizationId, userId: ctx.userId, system: "pje", target } },
      create: { organizationId: ctx.organizationId, userId: ctx.userId, system: "pje", target, label: getPjeTarget(target)!.label, ...data },
      update: data,
      select: { id: true },
    });
    ids.push(row.id);
  }
  await db.portalSession.deleteMany({ where: { accessId: { in: ids } } });
  await db.portalIdentity.update({ where: { id: identity.id }, data: { ssoCookiesEnc: null, ssoExpiresAt: null } });
  const jobId = await enqueue(ctx.organizationId, ids[0]!, "LOGIN_TEST", surface === "evolution" ? EVOLUTION_PJE_JOB_ORIGIN : undefined, { fresh: true });
  await db.portalAccess.update({ where: { id: ids[0]! }, data: { status: "CONNECTING", statusMessage: "Na fila para o teste de login.", statusAt: new Date() } });
  await unlockAccesses(ctx.organizationId, before.filter((r) => r.id !== ids[0]).map((r) => ({ ...r, authMethod })), surface);
  if (input.certificateId) await replaceRenewedCertificate(ctx, input.certificateId, surface);
  await audit({ action: "portal_access.save", organizationId: ctx.organizationId, userId: ctx.userId, resourceType: "portal_access", resourceId: ids[0], metadata: { system: "pje", targets, withOtp: Boolean(otpSecret) }, meta: ctx.meta });
  return { ids, jobId };
}

/** Família de sistemas com login nacional único: todos os PJe usam o mesmo SSO e o mesmo 2º fator. */
export const PJE_FAMILY = "pje";

type CredentialSource = { secretEnc: string; certificateId: string | null; authMethod: string; identity?: { secretEnc: string; certificateId: string | null; authMethod: string } | null };
/** Credencial que vale para um acesso: a única do advogado, quando existir; senão a cópia própria (acessos antigos/eproc). */
export function effectiveCredential(access: CredentialSource): { secretEnc: string; certificateId: string | null; authMethod: string } {
  const src = access.identity ?? access;
  return { secretEnc: src.secretEnc, certificateId: src.certificateId, authMethod: src.authMethod };
}

export type PjeIdentitySummary = {
  exists: boolean;
  documentHint: string | null;
  hasOtp: boolean;
  hasCertificate: boolean;
  certificateLabel: string | null;
  updatedAt: Date | null;
  tribunals: { total: number; connected: number; working: number; needsAction: number };
  /** e-SAJ do TJSP ligado com esta credencial (null = ainda não ligado). */
  esaj: { id: string; enabled: boolean; status: string; statusMessage: string | null } | null;
};

/** Resumo da credencial PJe do próprio usuário (nunca devolve segredo) e a situação dos tribunais ligados a ela. */
export async function getMyPjeIdentity(ctx: TenantContext, surface: PortalAccessSurface = "evolution"): Promise<PjeIdentitySummary> {
  assertPortalSurface(surface);
  assertPortalPermission(ctx, surface);
  const identity = await db.portalIdentity.findUnique({
    where: { organizationId_userId_family: { organizationId: ctx.organizationId, userId: ctx.userId, family: PJE_FAMILY } },
    include: { certificate: { select: { label: true } }, accesses: { select: { id: true, system: true, target: true, status: true, enabled: true, statusMessage: true } } },
  });
  const empty = { total: 0, connected: 0, working: 0, needsAction: 0 };
  if (!identity) return { exists: false, documentHint: null, hasOtp: false, hasCertificate: false, certificateLabel: null, updatedAt: null, tribunals: empty, esaj: null };
  const esajRow = identity.accesses.find((a) => a.system === ESAJ_SYSTEM && a.target === ESAJ_TARGET_KEY);
  let secret: PortalSecret | null = null;
  try { secret = JSON.parse(openBytes(identity.secretEnc, requireKey()).toString("utf8")) as PortalSecret; } catch { secret = null; }
  const on = identity.accesses.filter((a) => a.enabled);
  return {
    exists: true,
    documentHint: secret?.document ? hint(secret.document) : null,
    hasOtp: Boolean(secret?.otpSecret),
    hasCertificate: Boolean(identity.certificateId),
    certificateLabel: identity.certificate?.label ?? null,
    updatedAt: identity.updatedAt,
    tribunals: {
      total: identity.accesses.length,
      connected: on.filter((a) => a.status === "CONNECTED").length,
      working: on.filter((a) => ["PENDING", "CONNECTING", "SYNCING"].includes(a.status)).length,
      needsAction: on.filter((a) => ["NEEDS_ACTION", "ERROR"].includes(a.status)).length,
    },
    esaj: esajRow ? { id: esajRow.id, enabled: esajRow.enabled, status: esajRow.status, statusMessage: esajRow.statusMessage } : null,
  };
}

/**
 * Liga (ou testa de novo) o e-SAJ do TJSP com o certificado da credencial única do PJe.
 * O robô só testa o login por HTTP; não lê intimações nem documentos nesta etapa.
 */
export async function enableEsaj(ctx: TenantContext, surface: PortalAccessSurface = "evolution") {
  assertPortalSurface(surface);
  assertPortalPermission(ctx, surface);
  await requireOwnMfa(ctx.userId);
  const identity = await db.portalIdentity.findUnique({ where: { organizationId_userId_family: { organizationId: ctx.organizationId, userId: ctx.userId, family: PJE_FAMILY } } });
  if (!identity) throw new ConflictError("Cadastre primeiro a credencial do PJe com certificado; o e-SAJ usa o mesmo certificado.");
  if (!identity.certificateId || identity.authMethod !== "CERTIFICATE") throw new ConflictError("O e-SAJ entra com certificado digital: cadastre um certificado A1 na credencial do PJe.");
  await assertCertificateUsable(ctx, identity.certificateId, "portal");
  const data = { identityId: identity.id, authMethod: identity.authMethod, certificateId: identity.certificateId, secretEnc: identity.secretEnc, ...CLEAN_SLATE, enabled: true, status: "CONNECTING", statusMessage: "Na fila para o teste de login no e-SAJ (certificado da credencial do PJe).", statusAt: new Date() };
  const row = await db.portalAccess.upsert({
    where: { organizationId_userId_system_target: { organizationId: ctx.organizationId, userId: ctx.userId, system: ESAJ_SYSTEM, target: ESAJ_TARGET_KEY } },
    create: { organizationId: ctx.organizationId, userId: ctx.userId, system: ESAJ_SYSTEM, target: ESAJ_TARGET_KEY, label: ESAJ_TARGET_LABEL, ...data },
    update: data,
    select: { id: true },
  });
  // um pedido velho (robô parado) expiraria logo depois: não serve para este clique
  await db.robotJob.updateMany({ where: { accessId: row.id, status: "QUEUED", createdAt: { lt: new Date(Date.now() - ESAJ_JOB_TTL_MS) } }, data: { status: "FAILED", message: ESAJ_JOB_EXPIRED, finishedAt: new Date() } });
  const jobId = await enqueue(ctx.organizationId, row.id, "LOGIN_TEST", EVOLUTION_ESAJ_JOB_ORIGIN);
  await audit({ action: "portal_access.enable", organizationId: ctx.organizationId, userId: ctx.userId, resourceType: "portal_access", resourceId: row.id, metadata: { system: ESAJ_SYSTEM, target: ESAJ_TARGET_KEY, viaIdentity: true }, meta: ctx.meta });
  return { id: row.id, jobId };
}

/** Liga mais um tribunal PJe com a credencial única já cadastrada (sem pedir certificado, senha ou 2º fator de novo). */
export async function enablePjeTarget(ctx: TenantContext, targetKey: string, surface: PortalAccessSurface = "evolution") {
  assertPortalSurface(surface);
  assertPortalPermission(ctx, surface);
  await requireOwnMfa(ctx.userId);
  const target = getPjeTarget(targetKey);
  if (!target || (surface === "evolution" && !isRegionalPjeTarget(target))) throw new ValidationError("Tribunal inválido.", { targets: ["Escolha um tribunal da lista."] });
  const identity = await db.portalIdentity.findUnique({ where: { organizationId_userId_family: { organizationId: ctx.organizationId, userId: ctx.userId, family: PJE_FAMILY } } });
  if (!identity) throw new ConflictError("Cadastre primeiro o certificado e o autenticador do PJe em um tribunal; depois os outros ligam com um clique.");
  if (identity.certificateId) await assertCertificateUsable(ctx, identity.certificateId, surface !== "legacy" ? "portal" : "legacy");
  const data = { identityId: identity.id, authMethod: identity.authMethod, certificateId: identity.certificateId, secretEnc: identity.secretEnc, ...CLEAN_SLATE, enabled: true, status: "CONNECTING", statusMessage: "Na fila para o teste de login (credencial única do PJe).", statusAt: new Date() };
  const row = await db.portalAccess.upsert({
    where: { organizationId_userId_system_target: { organizationId: ctx.organizationId, userId: ctx.userId, system: "pje", target: target.key } },
    create: { organizationId: ctx.organizationId, userId: ctx.userId, system: "pje", target: target.key, label: target.label, ...data },
    update: data,
    select: { id: true },
  });
  const jobId = await enqueue(ctx.organizationId, row.id, "LOGIN_TEST", surface === "evolution" ? EVOLUTION_PJE_JOB_ORIGIN : undefined);
  await audit({ action: "portal_access.enable", organizationId: ctx.organizationId, userId: ctx.userId, resourceType: "portal_access", resourceId: row.id, metadata: { system: "pje", target: target.key, viaIdentity: true }, meta: ctx.meta });
  return { id: row.id, jobId };
}

const connectEprocSchema = z.object({
  targetKey: z.string().min(3).max(40),
  username: z.string().trim().max(30).optional(),
  password: z.string().max(40).optional(),
  certificateId: z.uuid(),
  otp: z.string().trim().max(2048).optional(),
}).strict();

/** Guarda e testa login eproc por certificado nos portais fixos do recorte regional. */
export async function connectEprocPortal(ctx: TenantContext, raw: unknown) {
  const surface: PortalAccessSurface = "evolution-eproc";
  assertPortalSurface(surface);
  assertPortalPermission(ctx, surface);
  const input = connectEprocSchema.parse(raw);
  if (!input.otp) throw new ValidationError("Informe a chave do autenticador do eproc.", { otp: ["A chave do autenticador é obrigatória."] });
  const key = requireKey();
  await requireOwnMfa(ctx.userId);
  await assertCertificateUsable(ctx, input.certificateId, "portal");
  const target = getEprocPortalTarget(input.targetKey);
  if (!target || !REGIONAL_CONNECTOR_COURTS.some((court) => court.code === target.courtCode)) {
    throw new ValidationError("Escolha um destino eproc do Sul ou Sudeste, nos ramos Estadual, Federal ou do Trabalho.", { targetKey: ["Este destino está fora do escopo permitido."] });
  }
  const otpSecret = parseCourtOtpSecret(input.otp);
  const secretEnc = sealBytes(Buffer.from(JSON.stringify({ document: input.username ?? "", password: input.password ?? "", otpSecret } satisfies PortalSecret), "utf8"), key);
  const data = { ...CLEAN_SLATE, authMethod: "CERTIFICATE", certificateId: input.certificateId, secretEnc, enabled: true, status: "PENDING", statusMessage: "Aguardando o primeiro teste de login por certificado no eproc.", statusAt: new Date() };
  const access = await db.portalAccess.upsert({
    where: { organizationId_userId_system_target: { organizationId: ctx.organizationId, userId: ctx.userId, system: EVOLUTION_EPROC_SYSTEM, target: target.key } },
    create: { organizationId: ctx.organizationId, userId: ctx.userId, system: EVOLUTION_EPROC_SYSTEM, target: target.key, label: target.label, ...data },
    update: data,
    select: { id: true },
  });
  await db.portalSession.deleteMany({ where: { accessId: access.id } });
  const jobId = await enqueue(ctx.organizationId, access.id, "LOGIN_TEST", EVOLUTION_EPROC_JOB_ORIGIN, { fresh: true });
  await db.portalAccess.update({ where: { id: access.id }, data: { status: "CONNECTING", statusMessage: "Na fila para o teste de login no eproc.", statusAt: new Date() } });
  await audit({ action: "portal_access.save", organizationId: ctx.organizationId, userId: ctx.userId, resourceType: "portal_access", resourceId: access.id, metadata: { system: EVOLUTION_EPROC_SYSTEM, target: target.key, withOtp: true }, meta: ctx.meta });
  await replaceRenewedCertificate(ctx, input.certificateId, surface);
  return { id: access.id, jobId };
}

export async function connectEprocTjmg(ctx: TenantContext, raw: unknown) {
  const input = typeof raw === "object" && raw !== null ? raw as Record<string, unknown> : {};
  return connectEprocPortal(ctx, { ...input, targetKey: "tjmg-1g" });
}

/** Enfileira a leitura inicial do acervo eproc depois de um login já validado. */
export async function syncEprocPortfolio(ctx: TenantContext, id: string) {
  assertPortalSurface("evolution-eproc");
  assertCan(ctx, "integrations:manage");
  assertCan(ctx, "cases:write");
  const access = await db.portalAccess.findFirst({
    where: { id, organizationId: ctx.organizationId, userId: ctx.userId, system: EVOLUTION_EPROC_SYSTEM, target: { in: EPROC_PORTAL_TARGETS.map((target) => target.key) } },
    select: { id: true, target: true, enabled: true, status: true },
  });
  if (!access) throw new NotFoundError("Acesso eproc não encontrado.");
  if (!access.enabled) throw new ConflictError("Ligue este acesso antes de importar o acervo.");
  if (access.status !== "CONNECTED") throw new ConflictError("Valide o login do tribunal antes de importar o acervo.");
  const jobId = await enqueue(ctx.organizationId, access.id, "SYNC_PORTFOLIO", EVOLUTION_EPROC_JOB_ORIGIN);
  await db.portalAccess.update({ where: { id: access.id }, data: { status: "SYNCING", statusMessage: "Importação do acervo na fila.", statusAt: new Date() } });
  await audit({ action: "portal_access.sync_portfolio", organizationId: ctx.organizationId, userId: ctx.userId, resourceType: "portal_access", resourceId: access.id, metadata: { system: EVOLUTION_EPROC_SYSTEM, target: access.target }, meta: ctx.meta });
  return { jobId };
}

/** PJe trabalhista: importa o acervo e sincroniza movimentações e documentos (o robô continua sozinho a retrocarga). */
export async function syncPjePortfolio(ctx: TenantContext, id: string) {
  assertPortalSurface("evolution");
  assertCan(ctx, "integrations:manage");
  assertCan(ctx, "cases:write");
  const access = await db.portalAccess.findFirst({
    where: { id, organizationId: ctx.organizationId, userId: ctx.userId, system: "pje", target: { in: PJE_TARGETS.filter(isRegionalPjeTarget).map((t) => t.key) } },
    select: { id: true, target: true, enabled: true, status: true },
  });
  if (!access) throw new NotFoundError("Acesso ao PJe não encontrado.");
  if (!isKzTarget(access.target)) throw new ConflictError("A importação do acervo ainda não está disponível para este tribunal; por enquanto, só nos TRTs.");
  if (!access.enabled) throw new ConflictError("Ligue este acesso antes de importar o acervo.");
  if (access.status !== "CONNECTED") throw new ConflictError("Valide o login do tribunal antes de importar o acervo.");
  const jobId = await enqueue(ctx.organizationId, access.id, "SYNC_PORTFOLIO", EVOLUTION_PJE_JOB_ORIGIN);
  await db.portalAccess.update({ where: { id: access.id }, data: { status: "SYNCING", statusMessage: "Importação do acervo na fila.", statusAt: new Date() } });
  await audit({ action: "portal_access.sync_portfolio", organizationId: ctx.organizationId, userId: ctx.userId, resourceType: "portal_access", resourceId: access.id, metadata: { system: "pje", target: access.target }, meta: ctx.meta });
  return { jobId };
}

/** Enfileira um novo teste de login (no máximo um por minuto por acesso). */
export async function testPortalAccess(ctx: TenantContext, id: string, surface: PortalAccessSurface = "legacy") {
  assertPortalSurface(surface);
  assertPortalPermission(ctx, surface);
  const a = await db.portalAccess.findFirst({ where: { id, organizationId: ctx.organizationId, userId: ctx.userId, ...(surface === "evolution" ? { system: "pje", target: { in: PJE_TARGETS.filter(isRegionalPjeTarget).map((t) => t.key) } } : {}), ...(surface === "evolution-eproc" ? { system: EVOLUTION_EPROC_SYSTEM, target: { in: EPROC_PORTAL_TARGETS.map((t) => t.key) } } : {}) } });
  if (!a) throw new NotFoundError("Acesso não encontrado.");
  if (!a.enabled) throw new ConflictError("Este acesso está desligado. Ligue-o antes de testar.");
  const last = await db.robotJob.findFirst({ where: { accessId: id }, orderBy: { createdAt: "desc" }, select: { createdAt: true, summary: true } });
  if (last && Date.now() - last.createdAt.getTime() < MIN_RETEST_MS) throw new ConflictError("Aguarde um minuto antes de testar de novo.");
  // senha recusada: repetir o mesmo login só agrava (pode bloquear a conta). A pessoa precisa corrigir os dados antes.
  const code = (last?.summary as { code?: string } | null)?.code;
  if (a.status === "NEEDS_ACTION" && (code === "BAD_CREDENTIALS" || code === "OTP_REJECTED")) throw new ConflictError("O PJe recusou os dados deste acesso. Corrija a senha ou o 2º fator em \"Atualizar certificado e autenticador\" antes de testar de novo.");
  const origin = surface === "evolution" ? EVOLUTION_PJE_JOB_ORIGIN : surface === "evolution-eproc" ? EVOLUTION_EPROC_JOB_ORIGIN : undefined;
  const jobId = await enqueue(ctx.organizationId, id, "LOGIN_TEST", origin);
  await db.portalAccess.update({ where: { id }, data: { ...CLEAN_SLATE, status: "CONNECTING", statusMessage: "Na fila para o teste de login.", statusAt: new Date() } });
  await audit({ action: "portal_access.test", organizationId: ctx.organizationId, userId: ctx.userId, resourceType: "portal_access", resourceId: id, meta: ctx.meta });
  return { jobId };
}

/** Acessos que cada tela pode ligar, desligar ou remover. O e-SAJ usa a credencial do PJe e é gerido junto com ele. */
function manageableBy(surface: PortalAccessSurface) {
  if (surface === "evolution") return { OR: [{ system: "pje", target: { in: PJE_TARGETS.filter(isRegionalPjeTarget).map((t) => t.key) } }, { system: ESAJ_SYSTEM, target: ESAJ_TARGET_KEY }] };
  if (surface === "evolution-eproc") return { system: EVOLUTION_EPROC_SYSTEM, target: { in: EPROC_PORTAL_TARGETS.map((t) => t.key) } };
  return {};
}

export async function setPortalAccessEnabled(ctx: TenantContext, id: string, enabled: boolean, surface: PortalAccessSurface = "legacy") {
  assertPortalSurface(surface);
  assertCan(ctx, "cases:read");
  const a = await db.portalAccess.findFirst({ where: { id, organizationId: ctx.organizationId, userId: ctx.userId, ...manageableBy(surface) }, select: { id: true } });
  if (!a) throw new NotFoundError("Acesso não encontrado.");
  await db.portalAccess.update({ where: { id }, data: { enabled } });
  await audit({ action: enabled ? "portal_access.enable" : "portal_access.disable", organizationId: ctx.organizationId, userId: ctx.userId, resourceType: "portal_access", resourceId: id, meta: ctx.meta });
}

/** O dono remove o próprio acesso; quem administra integrações remove o de qualquer pessoa (nunca lê o segredo). */
export async function deletePortalAccess(ctx: TenantContext, id: string, surface: PortalAccessSurface = "legacy") {
  // Revocation remains available while the Evolution pilot is off; deletion cannot
  // start a browser job or touch the retired BOX.
  if (surface === "legacy") assertBoxAvailable();
  const a = await db.portalAccess.findFirst({ where: { id, organizationId: ctx.organizationId, ...(can(ctx, "integrations:manage") ? {} : { userId: ctx.userId }), ...manageableBy(surface) }, select: { id: true, identityId: true } });
  if (!a) throw new NotFoundError("Acesso não encontrado.");
  await db.portalAccess.delete({ where: { id: a.id } });
  // Removido o último tribunal que usava a credencial única, ela também é apagada (o botão promete apagar as credenciais).
  let identityDeleted = false;
  if (a.identityId && !(await db.portalAccess.count({ where: { identityId: a.identityId } }))) {
    await db.portalIdentity.delete({ where: { id: a.identityId } }).catch(() => undefined);
    identityDeleted = true;
  }
  await audit({ action: "portal_access.delete", organizationId: ctx.organizationId, userId: ctx.userId, resourceType: "portal_access", resourceId: id, metadata: { identityDeleted }, meta: ctx.meta });
}

/**
 * Agendador: enfileira a leitura periódica dos acessos conectados. Desligado por padrão (ROBOT_SYNC_ENABLED=1 liga) até a
 * leitura das intimações ser conferida contra a tela real: cada leitura é um login no PJe e não deve ser repetido à toa.
 */
export async function enqueueDueSyncs(opts: { now?: Date; everyMinutes?: number } = {}) {
  assertBoxAvailable();
  const out = { enabled: process.env.ROBOT_SYNC_ENABLED === "1", queued: 0 };
  if (!out.enabled) return out;
  const now = opts.now ?? new Date();
  const before = new Date(now.getTime() - (opts.everyMinutes ?? 60) * 60_000);
  const due = await db.portalAccess.findMany({
    where: { enabled: true, status: "CONNECTED", organization: { deletedAt: null, suspendedAt: null }, OR: [{ lastSyncAt: null }, { lastSyncAt: { lt: before } }] },
    select: { id: true, organizationId: true },
    take: 200,
  });
  for (const a of due) {
    const open = await db.robotJob.findFirst({ where: { accessId: a.id, status: { in: ["QUEUED", "RUNNING"] } }, select: { id: true } });
    if (open) continue;
    await db.robotJob.create({ data: { organizationId: a.organizationId, accessId: a.id, kind: "SYNC_NOTICES" } });
    out.queued++;
  }
  return out;
}
