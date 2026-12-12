import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { db } from "@/lib/db/client";
import { __setAiProviderForTests, type AiProvider } from "@/lib/ai/provider";
import { setOrgAiEnabled } from "@/server/services/ai.service";
import { draftFromNotice, savedNoticeDraft } from "@/server/services/notice-draft.service";
import { makeOrgWithOwner } from "./helpers";

describe("intimação vira minuta (IA simulada)", () => {
  let A: Awaited<ReturnType<typeof makeOrgWithOwner>>;
  let noticeId: string;
  const calls: { system: string; user: string }[] = [];
  const reply = "### O QUE FOI DECIDIDO\n- Laudo pericial juntado.\n### O QUE FAZER\nManifestar sobre o laudo em 15 dias úteis.\n### MINUTA\nEXCELENTÍSSIMO SENHOR JUIZ... manifestação sobre o laudo.";
  const provider: AiProvider = { name: "teste", model: "m", async complete({ system, messages }) { calls.push({ system, user: messages[0]!.content }); return { text: reply, inputTokens: 10, outputTokens: 10, model: "m" }; } };

  beforeAll(async () => {
    A = await makeOrgWithOwner("notice-draft");
    __setAiProviderForTests(provider);
    await setOrgAiEnabled(A.ctx, true);
    const c = await db.case.create({ data: { organizationId: A.org.id, title: "Maria x Empresa", number: "1000999-43.2026.5.02.0001", createdById: A.ctx.userId } });
    const doc = await db.document.create({ data: { organizationId: A.org.id, caseId: c.id, name: "Decisão - laudo.pdf", storageKey: `k-${Date.now()}`, sha256: "x", mimeType: "application/pdf", sizeBytes: 10, currentVersion: 1 } });
    await db.documentText.create({ data: { organizationId: A.org.id, documentId: doc.id, version: 1, status: "EXTRACTED", content: "DECISÃO: intime-se a reclamante para manifestar-se sobre o laudo. CPF 529.982.247-25." } });
    await db.documentTemplate.create({ data: { organizationId: A.org.id, name: "Manifestação sobre laudo — padrão TSB", body: "MODELO DA CASA: Excelentíssimo..." } });
    noticeId = (await db.courtNotice.create({ data: { organizationId: A.org.id, caseId: c.id, caseNumber: c.number, title: "Intimação", content: "Vista do laudo pericial às partes, prazo de 15 dias.", receivedAt: new Date(), contentHash: `nd-${Date.now()}`, source: "IMPORTED", originKind: "DJEN_PUBLICATION", sourceSystem: "djen", courtCode: "TRT2" } })).id;
  });
  afterAll(() => __setAiProviderForTests(undefined));

  it("lê publicação, decisão nos autos e modelo do escritório; separa as seções e guarda a minuta", async () => {
    const r = await draftFromNotice(A.ctx, noticeId);
    expect(r.decided).toMatch(/Laudo pericial juntado/);
    expect(r.todo).toMatch(/15 dias úteis/);
    expect(r.minuta).toMatch(/^RASCUNHO GERADO POR IA/);
    expect(r.sources.model).toMatch(/padrão TSB/);
    const sent = calls.at(-1)!;
    expect(sent.user).toMatch(/<modelo_do_escritorio/);
    expect(sent.user).not.toMatch(/529\.982\.247-25/);
    expect(r.sources.decisions).toEqual(["Decisão - laudo.pdf"]);
    expect(sent.user).toMatch(/<decisao nome="Decisão - laudo.pdf">/);
    expect((await savedNoticeDraft(A.ctx, noticeId))?.minuta).toMatch(/manifestação sobre o laudo/);
  });
});
