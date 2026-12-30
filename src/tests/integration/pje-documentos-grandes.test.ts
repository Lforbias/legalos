import { describe, expect, it } from "vitest";
import type { KzClient } from "@/lib/robots/pje/kz-api";
import { PJE_TARGETS } from "@/lib/robots/pje/targets";
import { db } from "@/lib/db/client";
import { syncPjeKzAcervo } from "@/server/robots/pje-kz-sync";
import { makeOrgWithOwner } from "./helpers";

const CNJ = "0011883-97.2023.5.15.0032";
const pdf = Buffer.concat([Buffer.from("%PDF-1.7\n"), Buffer.alloc(9 * 1024 * 1024, 32)]);
const target = PJE_TARGETS.find((t) => t.key === "trt15-1g")!;

const client = {
  json: async (path: string) => {
    if (path.includes("/paineladvogado/")) return new URL(path, "http://x").searchParams.get("tipoPainelAdvogado") === "1" ? { resultado: [{ id: 5, numeroProcesso: CNJ }], totalRegistros: 1 } : { resultado: [], totalRegistros: 0 };
    if (path.includes("/partes")) return {};
    if (path.includes("/timeline")) return [{ id: 7, documento: true, tipo: "Petição", titulo: "Petição inicial", data: "2026-01-10T10:00:00", infoExpedientes: { expediente: false, expedienteAberto: false } }];
    return { numero: CNJ };
  },
  binary: async (_path: string, maxBytes: number) => (pdf.length > maxBytes ? { ok: false, reason: "TOO_LARGE", detail: "" } : { ok: true, bytes: pdf, contentType: "application/pdf" }),
} as unknown as KzClient;

describe("PJe: anexo grande", () => {
  it("disco no piso deixa pendente; depois entra inteiro, mesmo tendo sido recusado pelo limite antigo", async () => {
    const A = await makeOrgWithOwner("pje-grande");
    const run = () => syncPjeKzAcervo({ http: { client, painelUserId: 1 }, mode: "full", target, access: { id: "00000000-0000-4000-8000-000000000001", organizationId: A.org.id, userId: A.ctx.userId, target: target.key }, ctx: A.ctx, jobId: "j", onProgress: async () => undefined });
    const documents = () => db.document.findMany({ where: { organizationId: A.org.id } });

    process.env.STORAGE_MIN_FREE_MB = String(1024 ** 3);
    const full = await run().finally(() => { process.env.STORAGE_MIN_FREE_MB = "0"; });
    expect(full.message).toContain("pouco espaço em disco");
    expect(full.newEvents).toBe(1);
    expect(await documents()).toHaveLength(0);

    await db.$executeRaw`UPDATE eproc_case_sync_states SET state = jsonb_set(state, '{documents}', ${JSON.stringify({ "g1:doc:7": { status: "failed", lastError: "Arquivo acima do limite de 8 MB do LegalOS." } })}::jsonb) WHERE organization_id = ${A.org.id}::uuid`;
    expect((await run()).newDocuments).toBe(1);
    expect((await documents())[0]!.sizeBytes).toBe(pdf.length);
  });
});
