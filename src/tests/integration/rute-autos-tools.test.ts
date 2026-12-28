import { randomUUID } from "node:crypto";
import { beforeAll, describe, expect, it } from "vitest";
import { db } from "@/lib/db/client";
import { callTool } from "@/server/services/rute-tools.service";
import { setRuteFeature } from "@/server/services/rute-settings.service";
import { DOC_PAGE_CHARS } from "@/server/services/rute-autos-tools";
import { makeOrgWithOwner } from "./helpers";

const origin = { via: "API" as const, connection: null, provider: "test" };
const scopes = new Set(["read"] as const);

async function makeDoc(organizationId: string, owner: { caseId?: string; clientId?: string }, name: string, content: string | null) {
  const d = await db.document.create({ data: { organizationId, name, ...owner, mimeType: "application/pdf", sizeBytes: 1, sha256: "t", storageKey: `autos-${randomUUID()}` } });
  if (content !== null) await db.documentText.create({ data: { organizationId, documentId: d.id, version: 1, status: "EXTRACTED", method: "test", content, searchText: content.toLowerCase() } });
  return d;
}

describe("Hierarquia informacional — fase 1: agente lê os autos", () => {
  let a: Awaited<ReturnType<typeof makeOrgWithOwner>>;
  let b: Awaited<ReturnType<typeof makeOrgWithOwner>>;
  let caseId: string, secretId: string, clientId: string;
  let laudoId: string, longId: string, semTextoId: string, secretDocId: string, clientDocId: string, otherOrgDocId: string;

  beforeAll(async () => {
    a = await makeOrgWithOwner("autos-a"); b = await makeOrgWithOwner("autos-b");
    await setRuteFeature(a.ctx, "mcp", true, { consent: true });
    const client = await db.client.create({ data: { organizationId: a.org.id, name: "Cliente Autos", type: "PERSON" } });
    clientId = client.id;
    caseId = (await db.case.create({ data: { organizationId: a.org.id, title: "Burnout x Empresa", parties: { create: { organizationId: a.org.id, clientId, name: client.name, role: "PLAINTIFF", isOurClient: true } } } })).id;
    secretId = (await db.case.create({ data: { organizationId: a.org.id, title: "Sigiloso", confidential: true } })).id;
    laudoId = (await makeDoc(a.org.id, { caseId }, "Laudo psiquiátrico.pdf", "O perito conclui pela síndrome de esgotamento profissional relacionada ao trabalho.")).id;
    longId = (await makeDoc(a.org.id, { caseId }, "Autos completos.pdf", "x".repeat(DOC_PAGE_CHARS + 500))).id;
    semTextoId = (await makeDoc(a.org.id, { caseId }, "Foto.jpg", null)).id;
    secretDocId = (await makeDoc(a.org.id, { caseId: secretId }, "Segredo.pdf", "esgotamento sigiloso")).id;
    clientDocId = (await makeDoc(a.org.id, { clientId }, "RG.pdf", "documento de identidade")).id;
    const otherClient = await db.client.create({ data: { organizationId: b.org.id, name: "Externo", type: "PERSON" } });
    otherOrgDocId = (await makeDoc(b.org.id, { clientId: otherClient.id }, "Externo.pdf", "esgotamento externo")).id;
    await db.caseEvent.create({ data: { organizationId: a.org.id, caseId, source: "IMPORTED", kind: "PERICIA", title: "Juntada de laudo", description: "Laudo pericial confirma esgotamento" } });
    await db.caseNote.create({ data: { organizationId: a.org.id, caseId, body: "Cliente relata esgotamento desde 2024" } });
  });

  it("ler_documento devolve o texto em partes, com dono e continuação", async () => {
    const r = await callTool(a.ctx, scopes, origin, "ler_documento", { id: laudoId });
    expect(r.ok).toBe(true);
    expect(r.data).toMatchObject({ nome: "Laudo psiquiátrico.pdf", texto_situacao: "EXTRACTED", processo: { id: caseId }, proximo_desde: null });
    expect((r.data as { texto: string }).texto).toContain("esgotamento profissional");

    const p1 = (await callTool(a.ctx, scopes, origin, "ler_documento", { id: longId })).data as { proximo_desde: number; texto: string };
    expect(p1.texto).toHaveLength(DOC_PAGE_CHARS);
    expect(p1.proximo_desde).toBe(DOC_PAGE_CHARS);
    const p2 = (await callTool(a.ctx, scopes, origin, "ler_documento", { id: longId, desde: p1.proximo_desde })).data as { proximo_desde: number | null; texto: string };
    expect(p2.texto).toHaveLength(500);
    expect(p2.proximo_desde).toBeNull();
  });

  it("ler_documento diz quando não há texto e não vaza outro escritório", async () => {
    expect((await callTool(a.ctx, scopes, origin, "ler_documento", { id: semTextoId })).data).toMatchObject({ texto_situacao: "NAO_EXTRAIDO", texto: null });
    expect((await callTool(a.ctx, scopes, origin, "ler_documento", { id: otherOrgDocId })).status).toBe(404);
    expect((await callTool(a.ctx, scopes, origin, "ler_documento", { id: clientDocId })).data).toMatchObject({ cliente: { id: clientId }, processo: null });
  });

  it("buscar_nos_autos acha o termo em documentos, andamentos e notas só daquele processo", async () => {
    const r = await callTool(a.ctx, scopes, origin, "buscar_nos_autos", { caseId, q: "esgotamento" });
    expect(r.ok).toBe(true);
    const d = r.data as { documentos: { id: string; trecho: string }[]; andamentos: unknown[]; notas: unknown[] };
    expect(d.documentos.map((x) => x.id)).toEqual([laudoId]);
    expect(d.documentos[0]?.trecho).toContain("esgotamento");
    expect(d.andamentos).toHaveLength(1);
    expect(d.notas).toHaveLength(1);
    expect(d.documentos.map((x) => x.id)).not.toContain(secretDocId);
  });

  it("respeita sigilo e permissões", async () => {
    const limited = { ...a.ctx, isOwner: false, permissions: new Set(["ai:use", "cases:read", "documents:read"] as const) };
    expect((await callTool(limited, scopes, origin, "buscar_nos_autos", { caseId: secretId, q: "esgotamento" })).status).toBe(404);
    expect((await callTool(limited, scopes, origin, "ler_documento", { id: secretDocId })).ok).toBe(false);
    const noDocs = { ...a.ctx, isOwner: false, permissions: new Set(["ai:use", "cases:read"] as const) };
    const r = await callTool(noDocs, scopes, origin, "buscar_nos_autos", { caseId, q: "esgotamento" });
    expect(r.ok).toBe(true);
    expect((r.data as { documentos?: unknown }).documentos).toBeUndefined();
    expect((await callTool(noDocs, scopes, origin, "ler_documento", { id: laudoId })).status).toBe(403);
  });

  it("ver_processo e ver_cliente listam os documentos com a situação do texto", async () => {
    const p = (await callTool(a.ctx, scopes, origin, "ver_processo", { id: caseId })).data as { documentos: { id: string; texto: string }[] };
    expect(p.documentos.find((x) => x.id === laudoId)?.texto).toBe("EXTRACTED");
    expect(p.documentos.find((x) => x.id === semTextoId)?.texto).toBe("NAO_EXTRAIDO");
    const c = (await callTool(a.ctx, scopes, origin, "ver_cliente", { id: clientId })).data as { documentos_do_cliente: { id: string }[] };
    expect(c.documentos_do_cliente.map((x) => x.id)).toEqual([clientDocId]);
  });
});
