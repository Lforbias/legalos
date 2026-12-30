import { createHash } from "node:crypto";
import { beforeAll, describe, expect, it } from "vitest";
import { db } from "@/lib/db/client";
import { createCase, listCaseEvents } from "@/server/services/case.service";
import { ingestCourtDocument } from "@/server/services/court-document-ingest.service";
import { ingestCourtSync, type CourtSyncContract } from "@/server/services/court-sync-ingest.service";
import { listDocuments } from "@/server/services/document.service";
import { makeOrgWithOwner } from "./helpers";

const NUMBERS = ["0000001-68.2026.8.26.0100", "0000002-53.2026.8.26.0100", "0000003-38.2026.8.26.0100"]; // fictícios
let NUMBER = "";
const caseBase = { legacyNumber: "", title: "Caso", area: "", court: "TJSP", courtUnit: "", courtState: "", subject: "", claimValue: "", status: "ACTIVE" as const, phase: "", distributedAt: "", confidential: false, notes: "", responsibleId: "", clientId: "", clientRole: "PLAINTIFF" as const };
const bytes = Buffer.from("%PDF-1.4\nanexo de teste\n%%EOF");
const sha256 = createHash("sha256").update(bytes).digest("hex");

type Doc = CourtSyncContract["documents"][number];
const doc = (externalId: string, extra: Partial<Doc> = {}): Doc => ({ externalId, eventExternalId: "1", label: externalId.toUpperCase(), fileName: `${externalId}.pdf`, mediaType: "application/pdf", sizeBytes: bytes.length, sha256, retrievalStatus: "downloaded", error: null, ...extra });

function contract(syncId: string, documents: Doc[], degree = "1º grau"): CourtSyncContract {
  const now = new Date().toISOString();
  return {
    contractVersion: "1.0",
    sync: { syncId, status: "partial", startedAt: now, completedAt: now, cursor: null, coverage: { events: "complete", documents: "partial" }, counts: { events: 1, documents: documents.length, downloaded: 0, pending: 0, failed: 0 } },
    process: { processNumber: NUMBER, court: { tribunal: "TJSP", system: "EPROC", degree }, class: null, competence: null, status: null, courtUnit: null, filedAt: null, retrievedAt: now },
    events: [{ externalId: "1", occurredAt: "2026-01-10T12:00:00.000Z", title: "Petição inicial", description: null, documentIds: documents.map((d) => d.externalId) }],
    documents,
  };
}

describe("Anexos do tribunal na linha do tempo e na aba Documentos", () => {
  let A: Awaited<ReturnType<typeof makeOrgWithOwner>>;
  beforeAll(async () => { A = await makeOrgWithOwner("anexos-A"); });
  let next = 0;
  const newCase = async () => (await createCase(A.ctx, { ...caseBase, number: (NUMBER = NUMBERS[next++]!) })).id;
  const documentsOf = async (caseId: string) => (await listCaseEvents(A.ctx, caseId, "IMPORTED")).flatMap((e) => e.documents);
  const byName = async (caseId: string) => new Map((await documentsOf(caseId)).map((d) => [d.label, d]));

  it("duas sincronizações com o mesmo anexo mostram um só, salvo, e ele aparece em Documentos", async () => {
    const caseId = await newCase();
    const first = await ingestCourtSync(A.ctx, caseId, contract("r1", [doc("inic1")]));
    await ingestCourtDocument(A.ctx, first.id, "inic1", bytes);
    // rodada seguinte ainda traz o anexo como pendente: continua salvo
    await ingestCourtSync(A.ctx, caseId, contract("r2", [doc("inic1", { retrievalStatus: "pending" })]));
    const shown = await documentsOf(caseId);
    expect(shown).toHaveLength(1);
    expect(shown[0]).toMatchObject({ status: "captured", error: null });
    expect((await listDocuments(A.ctx, { caseId })).map((d) => d.name)).toEqual(["inic1.pdf"]);
  });

  it("salvo pelo 1º grau aparece salvo no andamento do 2º grau", async () => {
    const caseId = await newCase();
    const first = await ingestCourtSync(A.ctx, caseId, contract("g1", [doc("inic1")]));
    await ingestCourtDocument(A.ctx, first.id, "inic1", bytes);
    await ingestCourtSync(A.ctx, caseId, contract("g2", [doc("inic1", { retrievalStatus: "pending" })], "2º grau"), { degree: "2g" });
    expect((await documentsOf(caseId)).filter((d) => d.status !== "captured")).toEqual([]);
  });

  it("diz por que não guardou, o que aguarda lote, o que é indisponível e o que foi excluído", async () => {
    const caseId = await newCase();
    const first = await ingestCourtSync(A.ctx, caseId, contract("r1", [
      doc("perm"), doc("semmotivo"),
      doc("lote", { retrievalStatus: "pending", sha256: null }),
      doc("ciencia", { retrievalStatus: "pending", error: { code: "EXPEDIENTE_ABERTO", message: "Intimação em aberto." } }),
      doc("sigilo", { retrievalStatus: "not_available", error: { code: "SIGILOSO", message: "Documento sigiloso." } }),
      doc("excluido"),
    ]));
    await ingestCourtDocument(A.ctx, first.id, "excluido", bytes);
    await db.document.updateMany({ where: { caseId }, data: { deletedAt: new Date() } });
    const state = JSON.stringify({ documents: { perm: { status: "failed", lastError: "LegalOS: EACCES: permission denied, mkdir '/app/storage/x'" } } });
    await db.$executeRaw`INSERT INTO eproc_case_sync_states (organization_id, case_id, target, state, updated_at) VALUES (${A.org.id}::uuid, ${caseId}::uuid, 'teste', ${state}::jsonb, now())`;

    const shown = await byName(caseId);
    expect(shown.get("PERM")).toMatchObject({ status: "save_failed" });
    expect(shown.get("PERM")!.error).toContain("permissão");
    expect(shown.get("PERM")!.error).not.toContain("/app");
    expect(shown.get("SEMMOTIVO")).toMatchObject({ status: "save_failed", error: "O arquivo foi baixado do tribunal, mas não ficou gravado no LegalOS." });
    expect(shown.get("LOTE")).toMatchObject({ status: "pending", error: null });
    expect(shown.get("CIENCIA")).toMatchObject({ status: "blocked" });
    expect(shown.get("SIGILO")).toMatchObject({ status: "not_available" });
    expect(shown.get("EXCLUIDO")).toMatchObject({ status: "removed" });
  });
});
