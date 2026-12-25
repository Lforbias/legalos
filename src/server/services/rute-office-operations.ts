import { z } from "zod";
import { db } from "@/lib/db/client";
import { isYmd } from "@/lib/dates/ymd";
import { ConflictError, NotFoundError, ValidationError } from "@/lib/permissions/check";
import type { PermissionKey } from "@/lib/permissions/catalog";
import { assertCan, type TenantContext } from "@/server/context";
import { CASE_STATUSES, CASE_STATUS_LABEL, PARTY_ROLES, PARTY_ROLE_LABEL, caseSchema, type CaseInput } from "@/modules/cases/schemas";
import { HEARING_OUTCOMES, HEARING_OUTCOME_LABEL } from "@/modules/agenda/schemas";
import { appUrl } from "./auth.service";
import { assertNoMask, changePreview } from "./rute-preview";
import { legalosSignerSchema } from "@/modules/signatures/legalos-schemas";
import { SIGNATURE_KINDS } from "@/modules/signatures/schemas";
import { addParty, assertActiveMember, assertCaseVisible, updateCase } from "./case.service";
import { getClient } from "./client.service";
import { getEvent } from "./agenda.service";
import { recordHearingOutcome } from "./hearing-outcome.service";
import { createLegalosRequest } from "./signature-legalos.service";

/**
 * Rotinas do escritório que faltavam na IA: atualizar processo, incluir parte, resultado de audiência e envio para assinatura.
 * Só existem como proposta (propor_*): nenhuma tem ação direta, porque mudam o processo ou falam com pessoas de fora.
 */
const text = (n: number) => z.string().trim().max(n);
const date = z.string().refine(isYmd, "Use AAAA-MM-DD.");
const optionalId = z.uuid().or(z.literal(""));
/** Preenchidos pelo servidor na preparação (nunca pela IA). */
const target = { targetTitle: text(200).optional(), changePreview: text(6000).optional() };
const version = { expectedUpdatedAt: z.iso.datetime().optional(), ...target };

export const OFFICE_OPERATION_KINDS = {
  CASE_UPDATE: { label: "Atualizar dados, fase ou situação do processo", risk: "HIGH", permission: "cases:write" },
  CASE_PARTY_ADD: { label: "Incluir parte no processo", risk: "LOW", permission: "cases:write" },
  HEARING_OUTCOME: { label: "Registrar resultado de audiência", risk: "HIGH", permission: "deadlines:write" },
  SIGNATURE_SEND: { label: "Enviar documento para assinatura", risk: "HIGH", permission: "documents:write" },
} as const satisfies Record<string, { label: string; risk: "LOW" | "HIGH"; permission: PermissionKey }>;
export type OfficeOperationKind = keyof typeof OFFICE_OPERATION_KINDS;
export const isOfficeOperation = (k: string): k is OfficeOperationKind => Object.hasOwn(OFFICE_OPERATION_KINDS, k);

const CASE_FIELDS = ["number", "title", "area", "court", "courtUnit", "courtState", "subject", "claimValue", "phase", "status", "distributedAt", "responsibleId"] as const;

export const OFFICE_OPERATION_SCHEMAS = {
  CASE_UPDATE: z.object({
    caseId: z.uuid(), ...version,
    number: text(30).optional(), title: text(200).min(3).optional(), area: text(60).optional(), court: text(120).optional(), courtUnit: text(120).optional(), courtState: text(2).optional(),
    subject: text(2000).optional(), claimValue: text(20).optional(), phase: text(80).optional(), status: z.enum(CASE_STATUSES).optional(), distributedAt: date.or(z.literal("")).optional(), responsibleId: z.uuid().optional(),
  }).refine((v) => CASE_FIELDS.some((k) => v[k] !== undefined), "Informe ao menos um campo para alterar."),
  CASE_PARTY_ADD: z.object({ caseId: z.uuid(), role: z.enum(PARTY_ROLES), name: text(160).default(""), clientId: optionalId.default(""), document: text(24).default(""), lawyerName: text(160).default(""), ...target })
    .refine((v) => v.clientId || v.name.length >= 2, "Informe o nome da parte ou o cliente."),
  HEARING_OUTCOME: z.object({ eventId: z.uuid(), outcome: z.enum(HEARING_OUTCOMES), note: text(1000).default(""), ...version }),
  SIGNATURE_SEND: z.object({
    documentId: z.uuid(), title: text(200).min(2), kind: z.enum(SIGNATURE_KINDS).default("PROCURACAO"),
    signers: z.array(legalosSignerSchema).min(1).max(10), sequential: z.boolean().default(false), expiresInDays: z.number().int().min(1).max(90).default(15), documentVersion: z.number().int().optional(), ...target,
  }),
} satisfies Record<OfficeOperationKind, z.ZodType>;

/** Alvos que não podem ser trocados ao editar a proposta. */
export const OFFICE_TARGET_FIELDS = ["documentId", "documentVersion", "signers", "changePreview"];

const LABEL: Record<(typeof CASE_FIELDS)[number], string> = { number: "Número", title: "Título", area: "Área", court: "Tribunal", courtUnit: "Vara", courtState: "UF", subject: "Assunto", claimValue: "Valor da causa", phase: "Fase", status: "Situação", distributedAt: "Distribuído em", responsibleId: "Responsável" };
const userName = async (id: unknown) => (id ? ((await db.user.findUnique({ where: { id: id as string }, select: { name: true } }))?.name ?? "") : "");

function checkVersion(p: Record<string, unknown>, at: Date) {
  if (p.expectedUpdatedAt && p.expectedUpdatedAt !== at.toISOString()) throw new ConflictError("O registro foi alterado depois desta proposta. Consulte os dados atuais e crie uma nova proposta.");
}

async function loadCase(ctx: TenantContext, id: string) {
  await assertCaseVisible(ctx, id);
  return db.case.findFirstOrThrow({ where: { id, organizationId: ctx.organizationId, deletedAt: null } });
}

/** Mantém o que não foi informado. Sigilo, observações, natureza e sistema do tribunal nunca mudam por aqui. */
function caseInput(c: Awaited<ReturnType<typeof loadCase>>, p: Record<string, unknown>): CaseInput {
  const base: CaseInput = {
    number: c.number ?? "", legacyNumber: c.legacyNumber ?? "", title: c.title, area: c.area ?? "", court: c.court ?? "", courtUnit: c.courtUnit ?? "", courtState: c.courtState ?? "",
    subject: c.subject ?? "", claimValue: c.claimValue?.toString().replace(".", ",") ?? "", status: c.status, phase: c.phase ?? "",
    distributedAt: c.distributedAt?.toISOString().slice(0, 10) ?? "", confidential: c.confidential, notes: c.notes ?? "", responsibleId: "",
  };
  return { ...base, ...Object.fromEntries(CASE_FIELDS.filter((k) => p[k] !== undefined).map((k) => [k, p[k]])) };
}

export async function prepareOfficeOperation(ctx: TenantContext, kind: OfficeOperationKind, p: Record<string, unknown>): Promise<{ caseId?: string | null; clientId?: string | null }> {
  if (kind === "CASE_UPDATE") {
    assertNoMask(p);
    const c = await loadCase(ctx, p.caseId as string);
    const next = caseSchema.safeParse(caseInput(c, p));
    if (!next.success) throw new ValidationError(`Dados do processo inválidos: ${next.error.issues[0]?.path.join(".")} — ${next.error.issues[0]?.message}`);
    if (p.responsibleId) await assertActiveMember(ctx, p.responsibleId as string);
    const before = caseInput(c, {});
    before.responsibleId = (await db.caseMember.findFirst({ where: { caseId: c.id, role: "RESPONSIBLE" }, select: { userId: true } }))?.userId ?? "";
    const shown = async (k: (typeof CASE_FIELDS)[number], v: unknown) => (k === "responsibleId" ? await userName(v) : k === "status" ? CASE_STATUS_LABEL[v as (typeof CASE_STATUSES)[number]] : v);
    const rows: [string, unknown, unknown][] = [];
    for (const k of CASE_FIELDS) if (p[k] !== undefined) rows.push([LABEL[k], await shown(k, before[k]), await shown(k, p[k])]);
    p.changePreview = changePreview(rows);
    p.targetTitle = c.title.slice(0, 200);
    p.expectedUpdatedAt = c.updatedAt.toISOString();
    return { caseId: c.id };
  }
  if (kind === "CASE_PARTY_ADD") {
    const c = await loadCase(ctx, p.caseId as string);
    p.targetTitle = c.title.slice(0, 200);
    if (p.clientId) p.name = (await getClient(ctx, p.clientId as string)).name;
    p.changePreview = `Incluir ${String(p.name)} como ${PARTY_ROLE_LABEL[p.role as (typeof PARTY_ROLES)[number]]}`;
    return { caseId: c.id };
  }
  if (kind === "HEARING_OUTCOME") {
    const e = await getEvent(ctx, p.eventId as string);
    if (e.kind !== "HEARING") throw new ValidationError("O resultado só é registrado em audiências.");
    if (e.startsAt > new Date()) throw new ValidationError("A audiência ainda não aconteceu.");
    if (e.status === "CANCELED") throw new ValidationError("Esta audiência está cancelada.");
    if (e.outcome) throw new ConflictError("Esta audiência já tem resultado registrado. Altere pela agenda.");
    p.targetTitle = e.title.slice(0, 200);
    p.expectedUpdatedAt = e.updatedAt.toISOString();
    p.changePreview = `Audiência de ${e.date.split("-").reverse().join("/")}: ${HEARING_OUTCOME_LABEL[p.outcome as (typeof HEARING_OUTCOMES)[number]]}${p.note ? `\nAnotação: ${String(p.note)}` : ""}`;
    return { caseId: e.caseId, clientId: e.clientId };
  }
  assertCan(ctx, "documents:read");
  const doc = await db.document.findFirst({ where: { id: p.documentId as string, organizationId: ctx.organizationId, deletedAt: null }, select: { name: true, mimeType: true, caseId: true, clientId: true, currentVersion: true } });
  if (!doc) throw new NotFoundError("Documento não encontrado.");
  if (doc.caseId) await assertCaseVisible(ctx, doc.caseId);
  if (doc.mimeType !== "application/pdf") throw new ValidationError("Só é possível enviar PDF para assinar.");
  p.targetTitle = doc.name.slice(0, 200);
  p.documentVersion = doc.currentVersion;
  const signers = p.signers as { name: string; channel: string; email?: string; phone?: string }[];
  p.changePreview = [`PDF: ${doc.name} (versão ${doc.currentVersion}) — confira em ${appUrl(`/documentos/${String(p.documentId)}`)}`, ...signers.map((s) => `Assina: ${s.name}, convite por ${s.channel === "WHATSAPP" ? `WhatsApp ${s.phone ?? ""}` : `e-mail ${s.email ?? ""}`}`)].join("\n");
  return { caseId: doc.caseId, clientId: doc.clientId };
}

export async function executeOfficeOperation(ctx: TenantContext, kind: OfficeOperationKind, p: Record<string, unknown>): Promise<{ type: string; id: string }> {
  if (kind === "CASE_UPDATE") {
    const c = await loadCase(ctx, p.caseId as string);
    checkVersion(p, c.updatedAt);
    await updateCase(ctx, c.id, caseInput(c, p));
    return { type: "case", id: c.id };
  }
  if (kind === "CASE_PARTY_ADD") {
    await addParty(ctx, p.caseId as string, { role: p.role as CaseInput extends never ? never : (typeof PARTY_ROLES)[number], clientId: (p.clientId as string) ?? "", name: (p.name as string) ?? "", document: (p.document as string) ?? "", lawyerName: (p.lawyerName as string) ?? "" });
    return { type: "case", id: p.caseId as string };
  }
  if (kind === "HEARING_OUTCOME") {
    const e = await getEvent(ctx, p.eventId as string);
    checkVersion(p, e.updatedAt);
    if (e.outcome) throw new ConflictError("Esta audiência já tem resultado registrado.");
    await recordHearingOutcome(ctx, e.id, { outcome: p.outcome as (typeof HEARING_OUTCOMES)[number], note: (p.note as string) ?? "" });
    return { type: "agenda_event", id: e.id };
  }
  const doc = await db.document.findFirst({ where: { id: p.documentId as string, organizationId: ctx.organizationId, deletedAt: null }, select: { currentVersion: true } });
  if (!doc || doc.currentVersion !== p.documentVersion) throw new ConflictError("O documento mudou depois desta proposta. Confira a versão atual e crie uma nova proposta.");
  const r = await createLegalosRequest(ctx, { documentId: p.documentId, title: p.title, kind: p.kind, signers: p.signers, sequential: p.sequential, expiresInDays: p.expiresInDays });
  return { type: "signature_request", id: r.id };
}
