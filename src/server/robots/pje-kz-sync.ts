import { createHash } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import type { Page } from "playwright-core";
import { Prisma } from "@prisma/client";
import { db } from "@/lib/db/client";
import { logger } from "@/lib/logging/logger";
import { ConflictError, ValidationError } from "@/lib/permissions/check";
import { DISK_FLOOR_MESSAGE, hasDiskRoom } from "@/lib/storage/disk-guard";
import { formatCnj, isValidCnj } from "@/lib/validation/br-documents";
import { ingestCommunication } from "@/server/judicial/communication-ingest";
import {
  KZ_PAINEL,
  KzApiError,
  kzClient,
  kzCourtCode,
  kzDate,
  kzDocumentBlock,
  kzDocumentoPath,
  kzListPainel,
  kzPainelUserId,
  KzPainelError,
  kzPartes,
  kzProcesso,
  kzTimeline,
  type KzClient,
  type KzPainelRow,
  type KzPartes,
  type KzProcesso,
  type KzTimelineItem,
} from "@/lib/robots/pje/kz-api";
import type { PjeTarget } from "@/lib/robots/pje/targets";
import type { TenantContext } from "@/server/context";
import { sanitizeError } from "@/server/job-runs";
import { ingestCourtSync, type CourtSyncContract } from "@/server/services/court-sync-ingest.service";
import { classifyCourtFile, ingestCourtDocument } from "@/server/services/court-document-ingest.service";


/**
 * Acervo + processos do PJe trabalhista (TRTs) dentro do robô do LegalOS, com a sessão do login do cofre.
 *
 *   1. Lê o painel do advogado (acervo e arquivados) pela API interna do PJe.
 *   2. Vincula os processos que já existem no LegalOS (pelo número CNJ) e cria os que faltam.
 *   3. Para cada processo: completa a ficha (só campos vazios), partes (se não houver), movimentações e documentos.
 *
 * Somente leitura no tribunal. Documentos de intimação em aberto não são abertos (ciência). Os anexos entram em lotes:
 * o ponto de sincronização fica em `eproc_case_sync_states` (por escritório + processo + destino), gravado só depois da
 * ingestão, e a próxima execução continua de onde parou.
 */

const DOCS_PER_CASE = Math.max(1, Math.min(100, Number(process.env.PJE_SYNC_DOCS_PER_CASE ?? 25) || 25));
const DEFAULT_BUDGET_MS = 8 * 60_000;
/** Checagem leve: processo ativo cuja linha do tempo foi lida há mais que isto entra na rodada (padrão 25 min). */
const CHECK_TIMELINE_MS = Math.max(5, Number(process.env.PJE_CHECK_TIMELINE_MIN ?? 25) || 25) * 60_000;
const CHECK_BUDGET_MS = 4 * 60_000;
/** Pelo proxy lento cada leitura demora muito mais; a rodada só pausa (e agenda a continuação) depois de 40 min. */
const SLOW_BUDGET_MS = 40 * 60_000;

export type KzProgress = (message: string, level?: "INFO" | "SUCCESS" | "WARN" | "ERROR") => Promise<void>;

export type KzAcervoSummary = {
  caseResults?: Record<string, { ok: boolean; message: string; at: string }>;
  total: number;
  active: number;
  archived: number;
  listComplete: boolean;
  imported: number;
  linked: number;
  casesSynced: number;
  casesFailed: number;
  casesLeft: number;
  newEvents: number;
  newDocuments: number;
  pendingDocuments: number;
  blockedDocuments: number;
  /** Intimações (painel "Meus Expedientes") lidas da lista e registradas como novas nesta execução. */
  notices: number;
  newNotices: number;
  /** Id do advogado no painel do PJe (guardado com a sessão para a checagem sem navegador). */
  painelUserId: number;
  mode: "full" | "check";
  message: string;
  /** "partial"/"failed": a rodada não pode contar como sucesso (não avançar lastSyncAt). */
  status?: "ok" | "partial" | "failed";
  /** true só quando "Meus Expedientes" foi lido por inteiro e gravado (único caso em que lastNoticesAt avança). */
  noticesComplete?: boolean;
  /** Motivos da rodada parcial ou com falha. */
  problems?: string[];
  /** Documentos que falharam agora (tentados de novo) e os que não entram (formato ou não entregues). */
  failedDocuments?: number;
  refusedDocuments?: number;
};

/** Falhas seguidas num processo que encerram o lote (o tribunal está recusando ou fora do ar: não insiste). */
const MAX_CONSECUTIVE_FAILURES = 5;

/** Motivo curto de uma falha, sem endereço nem identificadores, para somar por tipo. */
function failureReason(detail: string): string {
  if (/^HTTP \d{3}$/.test(detail)) return detail;
  if (/timeout/i.test(detail)) return "tempo esgotado";
  if (/net::|ECONN|ENOTFOUND|ETIMEDOUT|socket|apiRequestContext/i.test(detail)) return "falha de rede";
  if (/HTTP 403|recusou este documento/i.test(detail)) return "HTTP 403";
  return detail.replace(/[\r\n]+/g, " ").slice(0, 80);
}
const countReason = (into: Record<string, number>, reason: string, n = 1) => { into[reason] = (into[reason] ?? 0) + n; };
const reasonText = (reasons: Record<string, number>) => Object.entries(reasons).sort((a, b) => b[1] - a[1]).slice(0, 4).map(([r, n]) => `${r}: ${n}`).join("; ");

/** Depois disto o documento que o PJe não entrega é dado como recusado (não prende a rodada como parcial para sempre). */
const MAX_DOC_ATTEMPTS = 5;

type DocState = { status: "saved" | "failed" | "blocked" | "retry"; attempts?: number; lastTriedAt?: string; fileName?: string; mediaType?: string; sizeBytes?: number; sha256?: string; lastError?: string | null };
type SyncState = { documents?: Record<string, DocState>; lastSyncAt?: string; kzId?: number };

async function loadState(organizationId: string, caseId: string, target: string): Promise<SyncState> {
  const rows = await db.$queryRaw<{ state: SyncState }[]>`SELECT state FROM eproc_case_sync_states WHERE organization_id = ${organizationId}::uuid AND case_id = ${caseId}::uuid AND target = ${target}`;
  return rows[0]?.state ?? {};
}

async function saveState(organizationId: string, caseId: string, target: string, state: SyncState) {
  const json = JSON.stringify(state);
  await db.$executeRaw`INSERT INTO eproc_case_sync_states (organization_id, case_id, target, state, updated_at)
    VALUES (${organizationId}::uuid, ${caseId}::uuid, ${target}, ${json}::jsonb, now())
    ON CONFLICT (organization_id, case_id, target) DO UPDATE SET state = EXCLUDED.state, updated_at = now()`;
}

const digits = (v: string) => v.replace(/\D/g, "");

/** Extensão a partir do conteúdo (não do nome): o LegalOS só guarda formatos da lista de permissão. */
export function kzFileExtension(bytes: Buffer, contentType: string): string | null {
  if (bytes.subarray(0, 5).toString("latin1") === "%PDF-") return "pdf";
  if (bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) return "png";
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return "jpg";
  if (contentType.includes("html") || /^(<!doctype html|<html)[\s>]/i.test(markupHead(bytes))) return "html";
  if (contentType.startsWith("text/plain")) return "txt";
  // Peças que não são PDF nem imagem: a ingestão do tribunal guarda só para download.
  const head = bytes.subarray(0, 12).toString("latin1");
  if (head.startsWith("PK\x03\x04")) return contentType.includes("wordprocessingml") ? "docx" : contentType.includes("spreadsheetml") ? "xlsx" : "zip";
  if (head.slice(4, 8) === "ftyp") return "mp4";
  if (head.startsWith("ID3")) return "mp3";
  if (head.startsWith("OggS")) return "ogg";
  if (head.startsWith("{\\rtf")) return "rtf";
  if (head.startsWith("II*\x00") || head.startsWith("MM\x00*")) return "tif";
  if (head.startsWith("\x1a\x45\xdf\xa3")) return "webm";
  return null;
}

/** Começo do conteúdo sem BOM nem espaços, para reconhecer HTML/XML servido com o tipo errado ou sem tipo. */
const markupHead = (bytes: Buffer) => bytes.subarray(0, 512).toString("utf8").replace(/^\uFEFF?\s*/, "");

function docFileBase(item: KzTimelineItem): string {
  const base = (item.titulo || item.tipo || `Documento ${item.id}`).replace(/[\\/:*?"<>|\r\n]+/g, " ").replace(/\s+/g, " ").trim().slice(0, 120);
  return `${base} (${item.id})`;
}

/**
 * Página de erro ou de login entregue no lugar do documento (só se olha o que veio como HTML). As frases só valem em
 * páginas curtas: uma ata pode falar em "sessão encerrada" ou "erro material" sem ser tela de erro.
 */
export function kzLooksLikeErrorPage(bytes: Buffer): boolean {
  const sample = bytes.subarray(0, 200_000).toString("utf8");
  // resposta de erro em XML (ex.: AccessDenied do armazenamento, Fault de serviço): o elemento raiz diz que é erro
  if (/^(<\?xml[^>]*>\s*)?<([\w-]+:)?(error|errors|erro|fault)[\s/>]/i.test(markupHead(bytes)) || /<([\w-]+:)?Fault[\s>]/.test(sample.slice(0, 2_000))) return true;
  if (/<input\b[^>]*type\s*=\s*["']?password/i.test(sample)) return true;
  const title = sample.match(/<title\b[^>]*>([\s\S]*?)<\/title>/i)?.[1]?.replace(/\s+/g, " ").trim() ?? "";
  if (/^(erro(?![a-zà-ú]| material)|error\b|login\b|acesso negado|403\b|404\b|50\d\b)/i.test(title)) return true;
  const text = sample.replace(/<(script|style|head)\b[^>]*>[\s\S]*?<\/\1>/gi, " ").replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim();
  return text.length < 600 && /access denied|request rejected|sess[aã]o (expirada|expirou|encerrada)|acesso negado|erro (inesperado|interno)|service unavailable|bad gateway/i.test(text);
}

const PARTY_ROLE: Record<string, "PLAINTIFF" | "DEFENDANT" | "THIRD_PARTY"> = { ATIVO: "PLAINTIFF", PASSIVO: "DEFENDANT" };

/** Monta o contrato v1.0 da ingestão a partir da linha do tempo do PJe. */
export function buildKzContract(args: {
  courtCode: string;
  degree: string;
  idPrefix: string;
  syncId: string;
  startedAt: Date;
  number: string;
  processo: KzProcesso;
  timeline: KzTimelineItem[];
  state: SyncState;
  downloaded: Map<string, { fileName: string; mediaType: string; sizeBytes: number; sha256: string }>;
  failed: Map<string, string>;
}): CourtSyncContract {
  const { processo, timeline, state, downloaded, failed, idPrefix } = args;
  const now = new Date().toISOString();
  const items = timeline.filter((t) => t.ativo !== false);
  const events: CourtSyncContract["events"] = [];
  const documents: CourtSyncContract["documents"] = [];
  for (const item of items) {
    const at = kzDate(item.data)?.toISOString() ?? null;
    if (!item.documento) {
      events.push({ externalId: `${idPrefix}:mov:${item.id}`, occurredAt: at, title: (item.titulo || "Movimentação").slice(0, 1000), description: item.codigoMovimentoCNJ ? `Código CNJ ${item.codigoMovimentoCNJ}` : null, documentIds: [] });
      continue;
    }
    const docId = `${idPrefix}:doc:${item.id}`;
    const block = kzDocumentBlock(item);
    const saved = state.documents?.[docId];
    const now_ = downloaded.get(docId);
    const fail = failed.get(docId);
    const signer = item.nomeSignatario ? ` · assinado por ${item.nomeSignatario}` : "";
    events.push({ externalId: docId, occurredAt: at, title: `Documento juntado: ${(item.titulo || item.tipo || "documento").slice(0, 900)}`, description: `${item.tipo ?? "Documento"}${signer}`.slice(0, 30000), documentIds: [docId] });
    const meta = now_ ?? (saved?.status === "saved" && saved.sha256 && saved.sizeBytes != null ? { fileName: saved.fileName!, mediaType: saved.mediaType!, sizeBytes: saved.sizeBytes, sha256: saved.sha256 } : null);
    if (meta) {
      documents.push({ externalId: docId, eventExternalId: docId, label: (item.tipo ?? null)?.slice(0, 300) ?? null, fileName: meta.fileName, mediaType: meta.mediaType, sizeBytes: meta.sizeBytes, sha256: meta.sha256, retrievalStatus: "downloaded", error: null });
    } else if (block === "SIGILOSO") {
      documents.push({ externalId: docId, eventExternalId: docId, label: item.tipo ?? null, fileName: `${docFileBase(item)}.pdf`, mediaType: null, sizeBytes: null, sha256: null, retrievalStatus: "not_available", error: { code: "SIGILOSO", message: "Documento sigiloso no PJe: o LegalOS não o baixa." } });
    } else if (block === "EXPEDIENTE_INCERTO") {
      documents.push({ externalId: docId, eventExternalId: docId, label: item.tipo ?? null, fileName: `${docFileBase(item)}.pdf`, mediaType: null, sizeBytes: null, sha256: null, retrievalStatus: "pending", error: { code: "EXPEDIENTE_INCERTO", message: "O PJe não informou se este documento é de intimação em aberto. Na dúvida, o LegalOS não o abre, para não registrar ciência. Confira pelo PJe." } });
    } else if (block === "EXPEDIENTE_ABERTO") {
      documents.push({ externalId: docId, eventExternalId: docId, label: item.tipo ?? null, fileName: `${docFileBase(item)}.pdf`, mediaType: null, sizeBytes: null, sha256: null, retrievalStatus: "pending", error: { code: "EXPEDIENTE_ABERTO", message: "Intimação em aberto: o LegalOS não abre o documento para não registrar ciência. Tome ciência pelo PJe; ele será baixado na próxima sincronização." } });
    } else if (fail ?? (saved?.status === "failed" ? saved.lastError : null)) {
      documents.push({ externalId: docId, eventExternalId: docId, label: item.tipo ?? null, fileName: `${docFileBase(item)}.pdf`, mediaType: null, sizeBytes: null, sha256: null, retrievalStatus: "failed", error: { code: "DOWNLOAD_FAILED", message: (fail ?? saved?.lastError ?? "Falha ao baixar.").slice(0, 2000) } });
    } else {
      documents.push({ externalId: docId, eventExternalId: docId, label: item.tipo ?? null, fileName: `${docFileBase(item)}.pdf`, mediaType: null, sizeBytes: null, sha256: null, retrievalStatus: "pending", error: null });
    }
  }
  const allDone = documents.every((d) => d.retrievalStatus === "downloaded" || d.retrievalStatus === "not_available");
  return {
    contractVersion: "1.0",
    sync: {
      syncId: args.syncId,
      status: allDone ? "complete" : "partial",
      startedAt: args.startedAt.toISOString(),
      completedAt: now,
      cursor: null,
      coverage: { events: "complete", documents: allDone ? "complete" : "partial" },
      counts: {
        events: events.length,
        documents: documents.length,
        downloaded: documents.filter((d) => d.retrievalStatus === "downloaded").length,
        pending: documents.filter((d) => d.retrievalStatus === "pending").length,
        failed: documents.filter((d) => d.retrievalStatus === "failed").length,
      },
    },
    process: {
      processNumber: args.number,
      court: { tribunal: args.courtCode, system: "PJE", degree: args.degree },
      class: processo.classeJudicial?.descricao?.slice(0, 300) ?? null,
      competence: null,
      status: processo.labelStatusProcesso?.slice(0, 120) ?? null,
      courtUnit: processo.orgaoJulgador?.descricao?.slice(0, 500) ?? null,
      filedAt: (kzDate(processo.distribuidoEm) ?? kzDate(processo.autuadoEm))?.toISOString() ?? null,
      retrievedAt: now,
    },
    events,
    documents,
  };
}

/** Lê o painel e cria/vincula os processos no LegalOS. Devolve o mapa caseId → id do processo no PJe. */
async function importAcervo(args: { access: { id: string; organizationId: string; userId: string; target: string }; courtCode: string; rows: (KzPainelRow & { archived: boolean })[] }) {
  const { access, courtCode, rows } = args;
  const valid = rows.filter((r) => isValidCnj(r.numeroProcesso));
  const byDigits = new Map(valid.map((r) => [digits(r.numeroProcesso), r]));
  const wanted = [...byDigits.keys()];
  const linked: { caseId: string; row: KzPainelRow & { archived: boolean } }[] = [];
  let imported = 0;
  let alreadyPresent = 0;
  let removed = 0;
  await db.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`plan-processes:${access.organizationId}`}, 0))`;
    const existing = wanted.length ? await tx.$queryRaw<{ id: string; digits: string; court: string | null; court_system: string | null; court_monitoring: boolean }[]>`
      SELECT id, regexp_replace(number, '\\D', '', 'g') AS digits, court, court_system, court_monitoring FROM cases
      WHERE organization_id = ${access.organizationId}::uuid AND deleted_at IS NULL AND number IS NOT NULL
        AND regexp_replace(number, '\\D', '', 'g') = ANY(${wanted}::text[])` : [];
    const seen = new Set<string>();
    for (const row of existing) {
      if (seen.has(row.digits)) continue; // duplicado no escritório: usa o primeiro, não cria outro
      seen.add(row.digits);
      const kz = byDigits.get(row.digits)!;
      if (!row.court || !row.court_system) await tx.case.update({ where: { id: row.id }, data: { ...(row.court ? {} : { court: courtCode }), ...(row.court_system ? {} : { courtSystem: "pje" }) } });
      await tx.caseEvent.createMany({ data: [{
        organizationId: access.organizationId, caseId: row.id, source: "IMPORTED", kind: "COURT_PORTFOLIO_LINK",
        title: `Processo encontrado no acervo ${courtCode}/PJe`,
        description: "O processo já existia no LegalOS e foi vinculado ao acervo do PJe pelo número CNJ. Só campos vazios da ficha são completados com os dados do tribunal.",
        externalKey: `pje-portfolio:${access.target}:${kz.numeroProcesso}`, createdById: access.userId,
      }], skipDuplicates: true });
      if (row.court_monitoring) linked.push({ caseId: row.id, row: kz }); // desvinculado do tribunal: não busca andamentos
    }
    alreadyPresent = seen.size;
    // Processo que o escritório excluiu não volta a ser cadastrado pela varredura do acervo.
    const gone = new Set(wanted.length ? (await tx.$queryRaw<{ digits: string }[]>`
      SELECT DISTINCT regexp_replace(number, '\\D', '', 'g') AS digits FROM cases
      WHERE organization_id = ${access.organizationId}::uuid AND deleted_at IS NOT NULL AND number IS NOT NULL
        AND regexp_replace(number, '\\D', '', 'g') = ANY(${wanted}::text[])`).map((r) => r.digits).filter((d) => !seen.has(d)) : []);
    removed = gone.size;
    const fresh = [...byDigits.entries()].filter(([d]) => !seen.has(d) && !gone.has(d)).map(([, r]) => r);
    const [subscription, currentCount] = await Promise.all([
      tx.subscription.findUnique({ where: { organizationId: access.organizationId }, select: { plan: { select: { maxProcesses: true } } } }),
      tx.case.count({ where: { organizationId: access.organizationId, deletedAt: null } }),
    ]);
    const limit = subscription?.plan.maxProcesses;
    if (limit != null && currentCount + fresh.length > limit) {
      throw new ConflictError(`O acervo tem ${fresh.length} processo(s) novo(s), mas o plano permite até ${limit.toLocaleString("pt-BR")} processos ou casos. Atualize o plano para importar.`);
    }
    for (const row of fresh) {
      const created = await tx.case.create({ data: {
        organizationId: access.organizationId, number: row.numeroProcesso, nature: "JUDICIAL",
        title: row.classeJudicial ? `${row.classeJudicial} · ${row.numeroProcesso}`.slice(0, 300) : `Processo ${row.numeroProcesso}`,
        court: courtCode, courtSystem: "pje", courtUnit: row.descricaoOrgaoJulgador?.slice(0, 300) ?? null,
        status: row.archived ? "ARCHIVED" : "ACTIVE", archivedAt: row.archived ? kzDate(row.dataArquivamento) ?? new Date() : null,
        confidential: Boolean(row.segredoDeJustica), createdById: access.userId,
      }, select: { id: true } });
      await tx.caseMember.create({ data: { organizationId: access.organizationId, caseId: created.id, userId: access.userId, role: "RESPONSIBLE" } });
      await tx.caseEvent.create({ data: {
        organizationId: access.organizationId, caseId: created.id, source: "IMPORTED", kind: "COURT_PORTFOLIO_IMPORT",
        title: `Processo importado do acervo ${courtCode}/PJe`,
        description: "Cadastro criado a partir do painel do advogado no PJe. Vincule o cliente do escritório às partes.",
        externalKey: `pje-portfolio:${access.target}:${row.numeroProcesso}`, createdById: access.userId,
      } });
      linked.push({ caseId: created.id, row });
      imported += 1;
    }
  }, { timeout: 120_000 });
  return { linked, imported, alreadyPresent, removed, discarded: rows.length - valid.length };
}

/** Completa a ficha com o que o tribunal informa — só campos vazios; partes só se o processo não tiver nenhuma. */
async function enrichCase(organizationId: string, caseId: string, courtCode: string, number: string, p: KzProcesso, partes: KzPartes) {
  const current = await db.case.findFirst({ where: { id: caseId, organizationId }, select: { title: true, subject: true, courtUnit: true, courtState: true, distributedAt: true, phase: true, court: true, courtSystem: true, claimValue: true, _count: { select: { parties: true } } } });
  if (!current) return [] as string[];
  const data: Prisma.CaseUpdateInput = {};
  const cls = p.classeJudicial?.descricao?.trim();
  if (!current.courtUnit && p.orgaoJulgador?.descricao) data.courtUnit = p.orgaoJulgador.descricao.slice(0, 300);
  if (!current.subject && cls) data.subject = cls.slice(0, 300);
  if (!current.phase && p.labelStatusProcesso) data.phase = p.labelStatusProcesso.slice(0, 120);
  const filed = kzDate(p.distribuidoEm) ?? kzDate(p.autuadoEm);
  if (!current.distributedAt && filed) data.distributedAt = filed;
  const uf = p.localizacaoInicial?.endereco?.estado?.sigla;
  if (!current.courtState && uf && /^[A-Z]{2}$/.test(uf)) data.courtState = uf;
  if (current.claimValue == null && typeof p.valorDaCausa === "number" && Number.isFinite(p.valorDaCausa) && p.valorDaCausa > 0) data.claimValue = new Prisma.Decimal(p.valorDaCausa.toFixed(2));
  if (!current.court) data.court = courtCode;
  if (!current.courtSystem) data.courtSystem = "pje";
  if (cls && (/^Processo \d/.test(current.title) || current.title === `${number}`)) data.title = `${cls} · ${number}`.slice(0, 300);
  const changed = Object.keys(data);
  if (changed.length) await db.case.update({ where: { id: caseId }, data });
  if (current._count.parties === 0) {
    const rows = Object.entries(partes).flatMap(([polo, list]) => (list ?? []).filter((x) => x?.nome).map((x) => ({
      organizationId, caseId, role: PARTY_ROLE[polo] ?? "THIRD_PARTY" as const,
      name: x.nome!.slice(0, 300), document: (x.documento || x.cpf || null)?.slice(0, 40) ?? null,
    })));
    if (rows.length) { await db.caseParty.createMany({ data: rows.slice(0, 200) }); changed.push("partes"); }
  }
  return changed;
}

type OneCaseArgs = {
  client: KzClient; ctx: TenantContext; organizationId: string; target: PjeTarget; caseId: string; kzId: number; number: string; jobId: string; deadline: number;
  /** O painel ainda responde? Distingue "403 só deste processo/documento" de "a sessão caiu". */
  sessionAlive: () => Promise<boolean>;
};

/** Sincroniza UM processo: ficha, partes, movimentações e um lote de documentos. */
async function syncOneCase(args: OneCaseArgs) {
  // Sem limite de tamanho, os anexos esperam a ingestão em disco, não na memória do robô.
  const dir = await mkdtemp(path.join(tmpdir(), "legalos-pje-"));
  try {
    return await syncCaseFiles(args, dir);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

async function syncCaseFiles(args: OneCaseArgs, dir: string) {
  const { client, ctx, organizationId, target, caseId, kzId, number, jobId } = args;
  const courtCode = kzCourtCode(target.key);
  const degreeKey = target.key.endsWith("2g") ? "g2" : "g1";
  const startedAt = new Date();
  const [processo, partes, timeline] = await Promise.all([kzProcesso(client, kzId), kzPartes(client, kzId).catch(() => ({} as KzPartes)), kzTimeline(client, kzId)]);
  if (digits(processo.numero ?? "") && digits(processo.numero) !== digits(number)) throw new Error("O número do processo no PJe não confere com o do LegalOS.");
  const enriched = await enrichCase(organizationId, caseId, courtCode, number, processo, partes);

  const state = await loadState(organizationId, caseId, target.key);
  state.documents ??= {};
  state.kzId = kzId;
  // Recusados pelo antigo limite de tamanho ou de formato são baixados de novo.
  for (const [id, doc] of Object.entries(state.documents)) if (doc.status === "failed" && /acima do limite|muito grande|formato não suportado/i.test(doc.lastError ?? "")) delete state.documents[id];
  const downloaded = new Map<string, { fileName: string; mediaType: string; sizeBytes: number; sha256: string }>();
  const fileById = new Map<string, string>(); // anexo → arquivo temporário
  const failed = new Map<string, string>();
  let refusal = ""; // motivo que a pessoa pode resolver (ex.: espaço do plano ou do disco)
  // Nunca tentados primeiro (mais recentes na frente); os que falharam voltam do mais antigo ao mais novo, sem prender a fila.
  const triedAt = (id: number) => Date.parse(state.documents![`${degreeKey}:doc:${id}`]?.lastTriedAt ?? "") || 0;
  const candidates = timeline
    .filter((t) => t.documento && t.ativo !== false && !kzDocumentBlock(t))
    .filter((t) => { const s = state.documents![`${degreeKey}:doc:${t.id}`]; return !s || (s.status !== "saved" && s.status !== "failed"); })
    .sort((a, b) => triedAt(a.id) - triedAt(b.id) || (kzDate(b.data)?.getTime() ?? 0) - (kzDate(a.data)?.getTime() ?? 0))
    .slice(0, DOCS_PER_CASE);
  /** Falha que se repete no mesmo documento: conta e, no limite, desiste. Queda do servidor (5xx/rede) não conta. */
  const countFailure = (docId: string, msg: string) => {
    const attempts = (state.documents![docId]?.attempts ?? 0) + 1;
    const gaveUp = attempts >= MAX_DOC_ATTEMPTS;
    const lastError = gaveUp ? `Não baixado após ${attempts} tentativas: confira pelo PJe.` : msg;
    failed.set(docId, lastError);
    state.documents![docId] = { status: gaveUp ? "failed" : "retry", attempts, lastError, lastTriedAt: new Date().toISOString() };
  };
  const reasons: Record<string, number> = {};
  let streak = 0;
  let throttled = false;
  let firewalled = false;
  let lost: unknown = null; // sessão caída: grava o que já veio antes de repassar o erro
  /** Falha que não conta para desistir: só registra quando foi tentado. */
  const note = (docId: string, msg: string) => {
    failed.set(docId, msg);
    state.documents![docId] = { status: "retry", attempts: state.documents![docId]?.attempts ?? 0, lastError: msg, lastTriedAt: new Date().toISOString() };
  };
  const failedDownload = (docId: string, detail: string) => {
    streak += 1;
    countReason(reasons, failureReason(detail));
    logger.warn("robot.pje_kz_download_failed", { jobId, documentId: docId, reason: failureReason(detail) });
  };
  let attempted = 0;
  for (const item of candidates) {
    if (Date.now() > args.deadline) break;
    // Disco no piso: os anexos ficam pendentes (nada é marcado) e os andamentos seguem.
    if (!(await hasDiskRoom())) { refusal = DISK_FLOOR_MESSAGE; break; }
    if (streak >= MAX_CONSECUTIVE_FAILURES) break;
    if (attempted++) await new Promise((r) => setTimeout(r, 250));
    const docId = `${degreeKey}:doc:${item.id}`;
    try {
      const r = await client.binary(kzDocumentoPath(kzId, item.id), Number.POSITIVE_INFINITY);
      if (!r.ok) {
        // Falha HTTP fica para a próxima execução (não grava no ponto de sincronização).
        const msg = `O PJe não entregou o arquivo (${r.detail}); nova tentativa na próxima sincronização.`;
        failedDownload(docId, r.detail);
        if (/HTTP (403|404|410)/.test(r.detail)) countFailure(docId, msg);
        else note(docId, msg);
        if (r.detail === "HTTP 429") { throttled = true; break; }
        continue;
      }
      // Erro devolvido com "200": não vira documento e não é definitivo.
      const ext = kzFileExtension(r.bytes, r.contentType);
      const markup = ext === "html" || (ext === null && markupHead(r.bytes).startsWith("<"));
      if (!r.bytes.length || r.contentType.includes("json") || (markup && kzLooksLikeErrorPage(r.bytes))) {
        failedDownload(docId, "erro no lugar do arquivo");
        countFailure(docId, "O PJe devolveu um erro no lugar do arquivo; nova tentativa na próxima sincronização.");
        continue;
      }
      // Formato desconhecido entra como arquivo para download, igual à ingestão do tribunal.
      const file = classifyCourtFile(`${docFileBase(item)}.${ext ?? "bin"}`, r.bytes);
      const meta = { fileName: file.name, mediaType: file.mime, sizeBytes: r.bytes.length, sha256: createHash("sha256").update(r.bytes).digest("hex") };
      const temp = path.join(dir, String(fileById.size));
      await writeFile(temp, r.bytes, { mode: 0o600 });
      downloaded.set(docId, meta);
      fileById.set(docId, temp);
      streak = 0;
    } catch (error) {
      // Sessão caída interrompe o lote; recusa (403) de um documento só, com o painel respondendo, não.
      if (error instanceof KzApiError && !(error.status === 403 && await args.sessionAlive())) { lost = error; break; }
      // Bloqueio do firewall não é recusa do documento: não conta para desistir e encerra o lote.
      if (error instanceof KzApiError && error.firewall) {
        failedDownload(docId, error.message);
        note(docId, `${error.message} Nova tentativa na próxima sincronização.`);
        firewalled = true;
        break;
      }
      const forbidden = error instanceof KzApiError && error.status === 403;
      const msg = forbidden ? "O PJe recusou este documento (HTTP 403)." : (error instanceof Error ? error.message : "Falha ao baixar.").replace(/[\r\n]+/g, " ").slice(0, 300);
      const retry = `${msg} Nova tentativa na próxima sincronização.`;
      failedDownload(docId, msg);
      if (forbidden) countFailure(docId, retry);
      else note(docId, retry);
    }
  }

  const contract = buildKzContract({ courtCode, degree: target.key.endsWith("2g") ? "2º grau" : "1º grau", idPrefix: degreeKey, syncId: `robot_${jobId}_${caseId}`, startedAt, number, processo, timeline, state, downloaded, failed });
  const receipt = await ingestCourtSync(ctx, caseId, contract);
  let saved = 0;
  let saveFailed = 0;
  for (const [docId, temp] of fileById) {
    try {
      await ingestCourtDocument(ctx, receipt.id, docId, await readFile(temp));
      const meta = downloaded.get(docId)!;
      state.documents[docId] = { status: "saved", ...meta };
      saved += 1;
    } catch (error) {
      // Ex.: espaço do plano esgotado. Não marca como definitivo: guarda o motivo e tenta de novo na próxima execução.
      const code = (error as NodeJS.ErrnoException)?.code;
      const why = error instanceof ConflictError || error instanceof ValidationError ? error.message : `erro ao gravar o arquivo${code ? ` (${code})` : ""}`;
      state.documents[docId] = { status: "retry", attempts: state.documents[docId]?.attempts ?? 0, lastError: `LegalOS: ${why}`.slice(0, 500), lastTriedAt: new Date().toISOString() };
      countReason(reasons, `gravação: ${why.slice(0, 80)}`);
      saveFailed += 1;
      if (error instanceof ConflictError) refusal ||= error.message;
      logger.warn("robot.pje_kz_document_failed", { jobId, error: sanitizeError(error) });
    }
  }
  state.lastSyncAt = new Date().toISOString();
  await saveState(organizationId, caseId, target.key, state);
  if (lost) throw lost;
  const pending = contract.documents.filter((d) => d.retrievalStatus === "pending" && d.error?.code !== "EXPEDIENTE_ABERTO").length;
  const blocked = contract.documents.filter((d) => d.error?.code === "EXPEDIENTE_ABERTO" || d.error?.code === "EXPEDIENTE_INCERTO").length;
  const refused = contract.documents.filter((d) => d.retrievalStatus === "failed" && state.documents![d.externalId]?.status === "failed").length;
  const failedNow = saveFailed + [...failed.keys()].filter((id) => state.documents![id]?.status !== "failed").length;
  return { insertedEvents: receipt.insertedEvents, saved, pending: pending - contract.documents.filter((d) => d.error?.code === "EXPEDIENTE_INCERTO").length, blocked, failedNow, refused, refusal, reasons, throttled, firewalled, enriched, events: contract.events.length };
}

/**
 * Intimações do painel "Meus Expedientes": lidas da LISTA (sem abrir o documento, então sem registrar ciência) e gravadas
 * como evento do processo, uma vez por expediente. A data de ciência e o prazo vêm do próprio painel.
 */
async function recordNotices(args: { access: { organizationId: string; userId: string; target: string }; courtCode: string; rows: KzPainelRow[] }): Promise<number> {
  const rows = args.rows.filter((r) => r.idProcessoParteExpediente && isValidCnj(r.numeroProcesso));
  if (!rows.length) return 0;
  const byDigits = new Map(rows.map((r) => [digits(r.numeroProcesso), r])); // só para listar os números
  const cases = await db.$queryRaw<{ id: string; digits: string }[]>`
    SELECT id, regexp_replace(number, '\\D', '', 'g') AS digits FROM cases
    WHERE organization_id = ${args.access.organizationId}::uuid AND deleted_at IS NULL AND number IS NOT NULL AND regexp_replace(number, '\\D', '', 'g') = ANY(${[...byDigits.keys()]}::text[])`;
  const fmt = (v?: string | null) => { const d = kzDate(v); return d ? d.toLocaleString("pt-BR", { timeZone: "America/Sao_Paulo", dateStyle: "short", timeStyle: "short" }) : null; };
  const data = cases.flatMap((c) => rows.filter((r) => digits(r.numeroProcesso) === c.digits).map((r) => {
    const prazo = fmt(r.dataPrazoLegalParte);
    const ciencia = fmt(r.dataCienciaParte);
    const description = [
      `Intimação no PJe ${args.courtCode} (painel "Meus Expedientes").`,
      fmt(r.dataCriacaoExpediente) ? `Expedida em ${fmt(r.dataCriacaoExpediente)}.` : null,
      ciencia ? `Ciência registrada em ${ciencia}.` : "Ciência ainda não registrada: o LegalOS não abre o documento para não contar como ciência.",
      prazo ? `Prazo até ${prazo}${r.prazoVencido ? " (vencido)" : ""}.` : null,
      r.pendenteResposta ? "Aguarda resposta." : null,
    ].filter(Boolean).join(" ");
    return {
      organizationId: args.access.organizationId, caseId: c.id, source: "IMPORTED" as const, kind: "COURT_NOTICE",
      title: `Intimação no PJe ${args.courtCode}`, description, occurredAt: kzDate(r.dataCriacaoExpediente) ?? new Date(),
      externalKey: `pje-exp:${args.access.target}:${r.idProcessoParteExpediente}`, createdById: args.access.userId,
    };
  }));
  if (!data.length) return 0;
  const res = await db.caseEvent.createMany({ data, skipDuplicates: true });
  // Ciência ou prazo que surgiram depois da primeira leitura atualizam o andamento já gravado.
  if (res.count < data.length) {
    for (const d of data) {
      await db.caseEvent.updateMany({ where: { organizationId: d.organizationId, caseId: d.caseId, externalKey: d.externalKey, NOT: { description: d.description } }, data: { description: d.description } });
    }
  }
  return res.count;
}

/** Data do PJe (YYYY-MM-DD) no fuso de São Paulo. */
const kzYmd = (v?: string | null) => { const d = kzDate(v); return d ? d.toLocaleDateString("en-CA", { timeZone: "America/Sao_Paulo" }) : null; };

/**
 * Caixa única: cada intimação de "Meus Expedientes" vira um item da Central Judicial, ao lado das publicações do DJEN
 * (mesma porta de entrada, idempotente por `pje:<tribunal>:<expediente>`). Entra mesmo sem processo cadastrado — o
 * vínculo pelo número CNJ é automático quando o processo existe. Nunca abre o documento (não registra ciência).
 */
export async function inboxPjeNotices(args: { ctx: TenantContext; target: string; courtCode: string; rows: KzPainelRow[]; onFailure?: () => void }): Promise<number> {
  const fmt = (v?: string | null) => { const d = kzDate(v); return d ? d.toLocaleString("pt-BR", { timeZone: "America/Sao_Paulo", dateStyle: "short", timeStyle: "short" }) : null; };
  const today = new Date().toLocaleDateString("en-CA", { timeZone: "America/Sao_Paulo" });
  let created = 0;
  for (const r of args.rows) {
    if (!r.idProcessoParteExpediente) { args.onFailure?.(); continue; }
    const cnj = isValidCnj(r.numeroProcesso) ? formatCnj(r.numeroProcesso) : null;
    const prazo = fmt(r.dataPrazoLegalParte);
    const ciencia = fmt(r.dataCienciaParte);
    const content = [
      [r.classeJudicial, r.descricaoOrgaoJulgador].filter(Boolean).join(" — ") || null,
      [r.nomeParteAutora, r.nomeParteRe].filter(Boolean).join(" x ") || null,
      fmt(r.dataCriacaoExpediente) ? `Expedida em ${fmt(r.dataCriacaoExpediente)}.` : null,
      ciencia ? `Ciência registrada em ${ciencia}.` : "Ciência ainda não registrada no PJe. O LegalOS não abre o documento para não contar como ciência: abra no PJe quando for atuar.",
      prazo ? `Prazo até ${prazo}${r.prazoVencido ? " (vencido)" : ""}.` : null,
      r.pendenteResposta ? "Aguarda resposta." : null,
    ].filter(Boolean).join("\n");
    const officialId = `${args.target}:${r.idProcessoParteExpediente}`;
    try {
      const out = await ingestCommunication(args.ctx, {
        origin: "PRIVATE_COMMUNICATION", sourceSystem: "pje", officialId, courtCode: args.courtCode, cnj, kind: "INTIMACAO",
        title: `Intimação no PJe ${args.courtCode}${cnj ? ` — ${cnj}` : ""}`, content, publishedOn: kzYmd(r.dataCriacaoExpediente),
        orgao: r.descricaoOrgaoJulgador ?? null, classe: r.classeJudicial ?? null, link: null, cancelled: false,
        rawHash: createHash("sha256").update(JSON.stringify(r)).digest("hex"),
      }, { receivedOn: today, header: `Intimação no PJe ${args.courtCode} (painel "Meus Expedientes" do advogado), capturada pelo robô.\n\n` });
      if (out.outcome === "CREATED") created++;
    } catch (error) {
      args.onFailure?.();
      logger.warn("pje.notice_inbox_failed", { target: args.target, error: sanitizeError(error) });
    }
  }
  return created;
}

/** Importa o acervo e sincroniza os processos dentro do tempo disponível; a próxima execução continua o restante. */
export async function syncPjeKzAcervo(opts: {
  /** Navegador logado (importação/login) OU contexto HTTP da sessão guardada (checagem sem navegador). */
  page?: Page;
  http?: { client: KzClient; painelUserId: number };
  /** "check": só o acervo ativo (sem arquivados), só processos com linha do tempo vencida, orçamento menor. */
  mode?: "full" | "check";
  target: PjeTarget;
  access: { id: string; organizationId: string; userId: string; target: string };
  ctx: TenantContext;
  jobId: string;
  onProgress: KzProgress;
  heartbeat?: () => Promise<void>;
  budgetMs?: number;
  /** Saída pelo proxy (lenta): leituras esperam o quanto for preciso e a rodada ganha mais tempo antes de pausar. */
  slowNetwork?: boolean;
  /** Para o diagnóstico da tela do painel (nome da pessoa é removido). */
  names?: readonly string[];
  /** Id do painel guardado de um login anterior deste acesso, usado se a tela do painel não responder. */
  fallbackPainelUserId?: number | null;
}): Promise<KzAcervoSummary> {
  const { page, target, access, ctx, jobId, onProgress } = opts;
  const mode = opts.mode ?? "full";
  const deadline = Date.now() + (opts.budgetMs ?? (opts.slowNetwork ? SLOW_BUDGET_MS : mode === "check" ? CHECK_BUDGET_MS : DEFAULT_BUDGET_MS));
  const courtCode = kzCourtCode(target.key);
  if (!page && !opts.http) throw new Error("Sem navegador nem sessão para ler o PJe.");
  const client = opts.http?.client ?? kzClient(page!, target.origin, { slowNetwork: opts.slowNetwork });

  await onProgress(mode === "check" ? "Checagem rápida pela sessão guardada (sem navegador, somente leitura)." : "Lendo o painel do advogado no PJe (somente leitura).");
  const userId = opts.http?.painelUserId ?? await kzPainelUserId(page!, target.origin, { slowNetwork: opts.slowNetwork, names: opts.names, onDiagnostic: (line) => onProgress(line, "WARN") }).catch(async (error: unknown) => {
    // Só quando a tela não respondeu (nada foi recusado): a leitura do acervo, somente GET, confirma se o id vale.
    if (!(error instanceof KzPainelError) || error.refused || !opts.fallbackPainelUserId) throw error;
    await onProgress("A tela do painel não respondeu; usando a identificação do painel guardada do último acesso.", "WARN");
    return opts.fallbackPainelUserId;
  });
  const empty = { rows: [] as KzPainelRow[], total: 0, complete: true };
  const problems: string[] = [];
  const reason = (error: unknown) => (error instanceof Error ? error.message : "erro").replace(/[\r\n]+/g, " ").slice(0, 160);
  const isAuth = (error: unknown) => error instanceof KzApiError && (error.status === 401 || error.status === 403);

  // 1) Intimações primeiro e isoladas: uma falha no acervo não pode impedir a captura, e vice-versa.
  let expedientes = empty;
  let expedientesError: unknown = null;
  try {
    expedientes = await kzListPainel(client, userId, KZ_PAINEL.EXPEDIENTES);
  } catch (error) {
    expedientesError = error;
    logger.warn("robot.pje_kz_notices_failed", { jobId, error: sanitizeError(error) });
  }

  // 2) Acervo.
  let acervo = empty;
  let arquivados = empty;
  let acervoError: unknown = null;
  let unique: (KzPainelRow & { archived: boolean })[] = [];
  let linked: { caseId: string; row: KzPainelRow & { archived: boolean } }[] = [];
  let imported = 0;
  let alreadyPresent = 0;
  let discarded = 0;
  let removed = 0;
  try {
    [acervo, arquivados] = await Promise.all([
      kzListPainel(client, userId, KZ_PAINEL.ACERVO),
      mode === "check" ? Promise.resolve(empty) : kzListPainel(client, userId, KZ_PAINEL.ARQUIVADOS),
    ]);
    const rows = [...acervo.rows.map((r) => ({ ...r, archived: false })), ...arquivados.rows.map((r) => ({ ...r, archived: true }))];
    unique = [...new Map(rows.map((r) => [digits(r.numeroProcesso), r])).values()];
    ({ linked, imported, alreadyPresent, discarded, removed } = await importAcervo({ access, courtCode, rows: unique }));
  } catch (error) {
    acervoError = error;
    logger.warn("robot.pje_kz_portfolio_failed", { jobId, error: sanitizeError(error) });
  }

  // 3) Grava as intimações (depois do acervo só para vincular aos processos recém-criados).
  let noticesComplete = !expedientesError && expedientes.complete;
  let noticeFailures = 0;
  let newNotices = 0;
  try {
    await recordNotices({ access, courtCode, rows: expedientes.rows });
  } catch (error) {
    noticeFailures += 1;
    logger.warn("robot.pje_kz_notice_events_failed", { jobId, error: sanitizeError(error) });
  }
  newNotices = await inboxPjeNotices({ ctx, target: access.target, courtCode, rows: expedientes.rows, onFailure: () => { noticeFailures += 1; } });
  if (noticeFailures) noticesComplete = false;
  if (expedientesError) problems.push(`Não foi possível ler as intimações ("Meus Expedientes"): ${reason(expedientesError)}`);
  else if (!expedientes.complete) problems.push(`Lista de intimações incompleta (${expedientes.rows.length} de ${expedientes.total}).`);
  if (noticeFailures) problems.push(`${noticeFailures} intimação(ões) não puderam ser gravadas.`);
  if (newNotices) await onProgress(`${newNotices} intimação(ões) nova(s) em Publicações (lidas da lista; nenhum documento aberto).`, "SUCCESS");

  // Sessão recusada: as intimações lidas já foram gravadas; o robô refaz o login.
  if (isAuth(acervoError)) throw acervoError;
  if (acervoError) {
    problems.push(`A leitura do acervo falhou: ${reason(acervoError)}`);
  } else {
    await onProgress(mode === "check" ? `Painel lido: ${acervo.rows.length} no acervo e ${expedientes.rows.length} intimação(ões) em "Meus Expedientes".` : `Painel lido: ${acervo.rows.length} no acervo, ${arquivados.rows.length} arquivado(s) e ${expedientes.rows.length} intimação(ões) em "Meus Expedientes".`, "SUCCESS");
    await onProgress(`Acervo no LegalOS: ${imported} processo(s) novo(s) criado(s), ${alreadyPresent} já existente(s) vinculado(s)${removed ? `, ${removed} excluído(s) no escritório (não recadastrados)` : ""}${discarded ? `, ${discarded} com número inválido ignorado(s)` : ""}.`, "SUCCESS");
    if (!acervo.complete || !arquivados.complete) problems.push("A lista de processos do painel veio incompleta.");
  }

  // Ordem: primeiro os nunca sincronizados, depois os mais antigos; ativos antes dos arquivados.
  const lastSync = new Map<string, number>();
  if (linked.length) {
    const states = await db.$queryRaw<{ case_id: string; updated_at: Date }[]>`SELECT case_id, updated_at FROM eproc_case_sync_states WHERE organization_id = ${access.organizationId}::uuid AND target = ${target.key} AND case_id = ANY(${linked.map((l) => l.caseId)}::uuid[])`;
    for (const s of states) lastSync.set(s.case_id, s.updated_at.getTime());
  }
  const due = mode === "check" ? linked.filter((l) => !l.row.archived && Date.now() - (lastSync.get(l.caseId) ?? 0) >= CHECK_TIMELINE_MS) : linked;
  const queue = [...due].sort((a, b) => Number(a.row.archived) - Number(b.row.archived) || (lastSync.get(a.caseId) ?? 0) - (lastSync.get(b.caseId) ?? 0));

  const totals = { synced: 0, failed: 0, events: 0, docs: 0, pending: 0, blocked: 0, docsFailed: 0, refused: 0 };
  let refusal = "";
  const docReasons: Record<string, number> = {};
  const sessionAlive = () => kzListPainel(client, userId, KZ_PAINEL.ACERVO, 1).then(() => true, () => false);
  let left = queue.length;
  // resultado por processo: o painel de vinculação mostra o motivo de cada falha do PJe
  const caseResults: Record<string, { ok: boolean; message: string; at: string }> = {};
  let throttled = false;
  let firewalled = false;
  for (const { caseId, row } of queue) {
    if (Date.now() > deadline) break;
    try {
      const r = await syncOneCase({ client, ctx, organizationId: access.organizationId, target, caseId, kzId: row.id, number: row.numeroProcesso, jobId, deadline, sessionAlive });
      caseResults[caseId] = { ok: true, message: "", at: new Date().toISOString() };
      totals.synced += 1; totals.events += r.insertedEvents; totals.docs += r.saved; totals.pending += r.pending; totals.blocked += r.blocked; totals.docsFailed += r.failedNow; totals.refused += r.refused;
      refusal ||= r.refusal;
      for (const [why, n] of Object.entries(r.reasons)) countReason(docReasons, why, n);
      if (r.throttled) { throttled = true; problems.push("O PJe pediu para reduzir o ritmo (HTTP 429); o restante fica para a próxima execução."); }
      if (r.firewalled) { firewalled = true; problems.push("O firewall do tribunal bloqueou o acesso (HTTP 403) no download de documentos; o restante fica para a próxima execução."); }
      await onProgress(`${row.numeroProcesso}: ${r.insertedEvents} movimentação(ões) nova(s), ${r.saved} documento(s) salvo(s)${r.pending ? `, ${r.pending} na fila` : ""}${r.blocked ? `, ${r.blocked} de intimação em aberto ou em dúvida (não aberto)` : ""}${r.failedNow ? `, ${r.failedNow} com falha (${reasonText(r.reasons)})` : ""}${r.enriched.length ? `; ficha completada (${r.enriched.join(", ")})` : ""}.`, "SUCCESS");
    } catch (error) {
      // 403 com o painel ainda respondendo é recusa só deste processo: marca e segue (senão o login se repete sem fim).
      const caseForbidden = error instanceof KzApiError && error.status === 403 && await sessionAlive();
      if (caseForbidden) {
        // vai para o fim da fila para não ocupar a frente de todas as rodadas
        await saveState(access.organizationId, caseId, target.key, await loadState(access.organizationId, caseId, target.key)).catch(() => undefined);
      } else if (isAuth(error)) {
        if (mode === "check") throw error; // sessão guardada não vale mais: o robô refaz o login com navegador
        const what = (error as KzApiError).firewall ? "O firewall do tribunal bloqueou o acesso (HTTP 403)" : "O PJe encerrou a sessão";
        problems.push(`${what} no meio da sincronização.`);
        await onProgress(`${what} no meio da sincronização; o restante continua na próxima execução.`, "WARN");
        break;
      }
      totals.failed += 1;
      caseResults[caseId] = { ok: false, message: (error instanceof Error ? error.message : "erro").replace(/[\r\n]+/g, " ").slice(0, 200), at: new Date().toISOString() };
      logger.warn("robot.pje_kz_case_failed", { jobId, error: sanitizeError(error) });
      await onProgress(`${row.numeroProcesso}: não foi possível sincronizar agora (${(error instanceof Error ? error.message : "erro").slice(0, 120)}).`, "WARN");
    }
    left -= 1;
    await opts.heartbeat?.();
    if (throttled || firewalled) break;
  }
  const casesLeft = left;
  if (totals.failed) problems.push(`${totals.failed} processo(s) não puderam ser sincronizados.`);
  if (totals.docsFailed) problems.push(`${totals.docsFailed} documento(s) falharam e serão tentados de novo${Object.keys(docReasons).length ? ` (${reasonText(docReasons)})` : ""}.`);
  if (refusal) problems.push(`Documento não salvo: ${refusal}`);
  const status: "ok" | "partial" | "failed" = acervoError || (totals.failed > 0 && totals.synced === 0) ? "failed" : problems.length ? "partial" : "ok";
  const problemText = problems.length ? ` Atenção (${status === "failed" ? "falhou" : "parcial"}): ${problems.join(" ")}` : "";
  const extra = (totals.blocked ? ` ${totals.blocked} documento(s) de intimação em aberto ou em dúvida aguardam ciência/conferência no PJe.` : "")
    + (totals.refused ? ` ${totals.refused} documento(s) não entram no LegalOS (formato não aceito ou não entregues pelo PJe).` : "");
  const counts = {
    total: unique.length, active: acervo.rows.length, imported, linked: alreadyPresent,
    casesSynced: totals.synced, casesFailed: totals.failed, casesLeft, newEvents: totals.events, newDocuments: totals.docs,
    pendingDocuments: totals.pending, blockedDocuments: totals.blocked, notices: expedientes.rows.length, newNotices, painelUserId: userId, mode, caseResults,
    status, noticesComplete, problems, failedDocuments: totals.docsFailed, refusedDocuments: totals.refused,
  };
  // Os problemas vêm antes do resumo para não sumirem no corte do tamanho.
  if (mode === "check") {
    const msg = `Checagem ${courtCode}/PJe:${problemText} ${acervo.rows.length} processo(s) ativo(s), ${totals.synced} conferido(s) agora; ${totals.events} movimentação(ões), ${totals.docs} documento(s) e ${newNotices} intimação(ões) novas.`
      + (imported ? ` ${imported} processo(s) novo(s) no acervo.` : "") + extra;
    return { ...counts, archived: 0, listComplete: !acervoError && acervo.complete, message: msg.slice(0, 600) };
  }
  const message = `Acervo ${courtCode}/PJe:${problemText} ${unique.length} processo(s) (${acervo.rows.length} ativos, ${arquivados.rows.length} arquivados); ${imported} novo(s), ${alreadyPresent} vinculado(s). `
    + `${totals.synced} sincronizado(s) agora: ${totals.events} movimentação(ões) e ${totals.docs} documento(s) novos.`
    + (casesLeft || totals.pending ? ` Continua automaticamente: ${casesLeft} processo(s) e ${totals.pending} documento(s) na fila.` : status === "ok" && !totals.refused ? " Tudo em dia." : "")
    + extra;
  return { ...counts, archived: arquivados.rows.length, listComplete: !acervoError && acervo.complete && arquivados.complete, message: message.slice(0, 600) };
}
