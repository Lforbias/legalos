import { createHash } from "node:crypto";
import type { Page } from "playwright-core";
import { beforeAll, describe, expect, it } from "vitest";
import { db } from "@/lib/db/client";
import { getEprocPortalTarget } from "@/lib/robots/eproc/targets";
import { getObjectStream } from "@/lib/storage/local-storage";
import { computeCnjCheck } from "@/lib/validation/br-documents";
import { syncEprocCase } from "@/server/robots/eproc-case-sync";
import { makeOrgWithOwner } from "./helpers";

const HOST = "eproc1g.tjsp.jus.br";
const cnj = (seq: string) => `${seq}-${computeCnjCheck({ sequence: seq, year: "2025", segment: "8", court: "26", origin: "0100" })}.2025.8.26.0100`;
const sha = (b: Buffer) => createHash("sha256").update(b).digest("hex");

// PDF acima do antigo limite; PDF com lixo antes do cabeçalho; dois anexos de mesmo nome no evento; HTML; TIFF.
const FILES = [
  { id: "d-grande", label: "INIC1", type: "pdf", mime: "application/pdf", bytes: Buffer.concat([Buffer.from("%PDF-1.7\n"), Buffer.alloc(9 * 1024 * 1024, 32)]) },
  { id: "d-lixo", label: "PET1", type: "pdf", mime: "application/pdf", bytes: Buffer.from("\r\n\r\n%PDF-1.4\nconteudo\n%%EOF") },
  { id: "d-a", label: "OUT1", type: "pdf", mime: "application/pdf", bytes: Buffer.from("%PDF-1.4\nprimeiro") },
  { id: "d-b", label: "OUT1", type: "pdf", mime: "application/pdf", bytes: Buffer.from("%PDF-1.4\nsegundo anexo") },
  { id: "d-html", label: "DESPADEC1", type: "html", mime: "text/html", bytes: Buffer.from("<html><body><p>Decisão de teste.</p></body></html>") },
  { id: "d-tif", label: "DOC1", type: "tif", mime: "image/tiff", bytes: Buffer.concat([Buffer.from("49492a00", "hex"), Buffer.alloc(64, 1)]) },
];

function fakePage(number: string): Page {
  const url = `https://${HOST}/eproc/controlador.php?acao=processo_selecionar`;
  const field = { isVisible: async () => true, fill: async () => undefined, press: async () => undefined, count: async () => 1 };
  const rows = [{
    number: "1", date: "10/03/2025 10:00:00", description: "Petição inicial",
    documents: FILES.map((f) => ({ remoteDocumentId: f.id, remoteEventId: "1", href: `https://${HOST}/eproc/controlador.php?acao=acessar_documento&doc=${f.id}`, label: f.label, type: f.type })),
  }];
  const context = {
    pages: () => [page],
    request: { get: async (href: string) => {
      const file = FILES.find((f) => f.id === new URL(href).searchParams.get("doc"))!;
      return { ok: () => true, status: () => 200, headers: () => ({ "content-type": file.mime }), body: async () => file.bytes, url: () => href };
    } },
  };
  const page: unknown = {
    url: () => url,
    isClosed: () => false,
    context: () => context,
    goto: async () => undefined,
    locator: () => ({ first: () => field, innerText: async () => "" }),
    // a 1ª chamada recebe os padrões de busca; a 2ª, o domínio, e devolve o que a página mostraria
    evaluate: async (_fn: unknown, arg: unknown) => (typeof arg === "string" ? { cover: `Número do processo\n${number}`, rows, rowCount: rows.length } : undefined),
    waitForFunction: async () => ({ jsonValue: async () => "found" }),
    waitForLoadState: async () => undefined,
    waitForSelector: async () => undefined,
  };
  return page as Page;
}

describe("eproc: da captura do robô até o Document do processo", () => {
  let a: Awaited<ReturnType<typeof makeOrgWithOwner>>;
  let caseId: string;
  const number = cnj("1234567");
  const run = () => syncEprocCase({ page: fakePage(number), target: getEprocPortalTarget("tjsp-1g")!, ctx: a.ctx, caseId, jobId: "job-teste", onProgress: async () => undefined });
  const documents = () => db.document.findMany({ where: { organizationId: a.org.id, caseId } });
  const state = async () => (await db.$queryRaw<{ state: { documents: Record<string, { status: string; lastError: string | null; remoteDocumentId: string }> } }[]>`SELECT state FROM eproc_case_sync_states WHERE case_id = ${caseId}::uuid`)[0]!.state.documents;
  const remove = async (id: string) => {
    await db.caseEventDocument.deleteMany({ where: { documentId: id } });
    await db.documentVersion.deleteMany({ where: { documentId: id } });
    await db.document.delete({ where: { id } });
  };

  beforeAll(async () => {
    a = await makeOrgWithOwner("eproc-captura");
    caseId = (await db.case.create({ data: { organizationId: a.org.id, number, title: "Processo de teste", nature: "JUDICIAL", createdById: a.ctx.userId } })).id;
  });

  it("disco no piso: o andamento entra, nada é baixado e tudo fica para tentar de novo", async () => {
    process.env.STORAGE_MIN_FREE_MB = String(1024 ** 3);
    const out = await run().finally(() => { process.env.STORAGE_MIN_FREE_MB = "0"; });
    expect(out.message).toContain("pouco espaço em disco");
    expect(out.events).toBe(1);
    expect(await documents()).toHaveLength(0);
    expect(Object.values(await state()).map((d) => d.status)).toEqual(FILES.map(() => "failed"));
  });

  it("salva todos os anexos, inteiros, sem limite de tamanho", async () => {
    const out = await run();
    expect(out.message).toContain("todos os 6 documento(s)");
    const saved = await documents();
    expect(saved.map((d) => d.sha256).sort()).toEqual(FILES.map((f) => sha(f.bytes)).sort());
    expect(saved.find((d) => d.name.endsWith(".tif"))?.mimeType).toBe("image/tiff");
    const big = saved.find((d) => d.sizeBytes > 8 * 1024 * 1024)!;
    const read = Buffer.from(await new Response(await getObjectStream(big.storageKey)).arrayBuffer());
    expect(sha(read)).toBe(big.sha256);
    expect(await db.caseEventDocument.count({ where: { organizationId: a.org.id, caseId } })).toBe(FILES.length);
  });

  it("recusado pelo limite antigo, ou dado como salvo sem estar no LegalOS, é baixado de novo sem duplicar", async () => {
    const before = await documents();
    await remove(before.find((d) => d.sizeBytes > 8 * 1024 * 1024)!.id);
    await remove(before.find((d) => d.name.endsWith(".tif"))!.id);
    const docs = await state();
    Object.assign(Object.values(docs).find((d) => d.remoteDocumentId === "d-grande")!, { status: "skipped", lastError: "LegalOS: arquivo acima do limite de 8 MB." });
    await db.$executeRaw`UPDATE eproc_case_sync_states SET state = jsonb_set(state, '{documents}', ${JSON.stringify(docs)}::jsonb) WHERE case_id = ${caseId}::uuid`;

    expect((await run()).transferredDocuments).toBe(2);
    expect(await documents()).toHaveLength(FILES.length);
    expect((await run()).transferredDocuments).toBe(0);
  });
});
