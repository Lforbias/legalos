import { beforeAll, describe, expect, it } from "vitest";
import { createCase } from "@/server/services/case.service";
import { uploadDocument } from "@/server/services/document.service";
import { countPendingTexts, extractInBackground, getDocumentTextInfo } from "@/server/services/document-text.service";
import { addMember, makeOrgWithOwner } from "./helpers";

const caseBase = { number: "", legacyNumber: "", title: "Caso", area: "", court: "TJSP", courtUnit: "", courtState: "", subject: "", claimValue: "", status: "ACTIVE" as const, phase: "", distributedAt: "", confidential: false, notes: "", responsibleId: "", clientId: "", clientRole: "PLAINTIFF" as const };

describe("texto dos documentos: leitura automática depois do envio", () => {
  let A: Awaited<ReturnType<typeof makeOrgWithOwner>>;
  let B: Awaited<ReturnType<typeof makeOrgWithOwner>>;
  let lawyer: Awaited<ReturnType<typeof addMember>>;
  let fin: Awaited<ReturnType<typeof addMember>>;
  let id: string;

  beforeAll(async () => {
    A = await makeOrgWithOwner("auto-A");
    B = await makeOrgWithOwner("auto-B");
    lawyer = await addMember(A.org.id, "LAWYER", "auto-law");
    fin = await addMember(A.org.id, "FINANCE", "auto-fin");
    const secret = await createCase(A.ctx, { ...caseBase, title: "Sigiloso", confidential: true });
    id = (await uploadDocument(A.ctx, { caseId: secret.id }, { name: "nota.txt", buffer: Buffer.from("Acordo extrajudicial.") })).id;
  });

  it("não lê nem conta documento sigiloso de quem não é da equipe, nem de outro escritório", async () => {
    await extractInBackground(lawyer.ctx, id);
    await extractInBackground(B.ctx, id);
    await extractInBackground(fin.ctx, id);
    expect(await getDocumentTextInfo(A.ctx, id)).toBeNull();
    expect(await countPendingTexts(lawyer.ctx)).toBe(0);
    expect(await countPendingTexts(B.ctx)).toBe(0);
  });

  it("lê o texto e tira o documento da lista de pendentes", async () => {
    expect(await countPendingTexts(A.ctx)).toBe(1);
    await extractInBackground(A.ctx, id);
    expect(await getDocumentTextInfo(A.ctx, id)).toMatchObject({ status: "EXTRACTED" });
    expect(await countPendingTexts(A.ctx)).toBe(0);
  });
});
