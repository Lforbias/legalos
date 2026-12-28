import { beforeAll, describe, expect, it } from "vitest";
import { db } from "@/lib/db/client";
import { normalizeDjenItem } from "@/lib/djen/adapter";
import { parseDjenItem } from "@/lib/djen/client";
import { ingestCommunication } from "@/server/judicial/communication-ingest";
import { createDeadline, validateDeadline } from "@/server/services/deadline.service";
import { getCentralNotice } from "@/server/services/central-judicial.service";
import { noticeDossier } from "@/server/services/notice-dossier.service";
import { djenItem } from "../fixtures/djen-samples";
import { makeOrgWithOwner } from "./helpers";

describe("dossiê de diligência", () => {
  let A: Awaited<ReturnType<typeof makeOrgWithOwner>>;
  let noticeId: string;
  beforeAll(async () => {
    A = await makeOrgWithOwner("dossie");
    await db.case.create({ data: { organizationId: A.org.id, title: "Maria x Banco", number: "1000999-43.2026.5.02.0001", createdById: A.ctx.userId } });
    const it = parseDjenItem(djenItem({ id: 777001, hash: "HASHOFICIAL123", siglaTribunal: "TRT2", numero_processo: "10009994320265020001", data_disponibilizacao: "2026-12-01" }))!;
    const out = await ingestCommunication(A.ctx, normalizeDjenItem(it), { receivedOn: "2026-12-01", header: "", capturedAt: new Date("2026-12-01T10:00:00Z"), evidence: { djenHash: "HASHOFICIAL123" } });
    noticeId = out.noticeId!;
  });

  it("monta a linha do tempo com fonte, hash, certidão, leitura e prazo validado", async () => {
    const n = await getCentralNotice(A.ctx, noticeId); // marca a primeira leitura
    const d1 = await createDeadline(A.ctx, { caseId: n.caseId!, title: "Manifestação", kind: "", startDate: "2026-12-03", days: "8", countType: "BUSINESS", dueDate: "2026-12-14", internalDueDate: "", responsibleId: A.ctx.userId, notes: "", calculationNote: "" }, { sourceNoticeId: noticeId });
    await validateDeadline(A.ctx, d1.id);
    const d = await noticeDossier(A.ctx, noticeId);
    expect(d.notice.certidao).toMatch(/\/comunicacao\/HASHOFICIAL123\/certidao$/);
    const titles = d.steps.map((s) => s.title);
    expect(titles).toEqual(expect.arrayContaining(["Disponibilizada no Diário (DJEN)", "Capturada pelo LegalOS", "Vinculada ao processo", "Lida pela primeira vez no LegalOS", "Prazo criado: Manifestação", "Prazo validado: Manifestação"]));
    expect(d.steps.find((s) => s.title === "Capturada pelo LegalOS")!.proof).toMatch(/SHA-256/);
    expect(d.steps.find((s) => s.title.startsWith("Prazo validado"))!.who).toBeTruthy();
    const sorted = [...d.steps].sort((a, b) => a.at.localeCompare(b.at));
    expect(d.steps).toEqual(sorted);
  });
});
