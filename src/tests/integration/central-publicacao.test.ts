import { beforeAll, describe, expect, it } from "vitest";
import { db } from "@/lib/db/client";
import { todayYmd } from "@/lib/dates/ymd";
import { createEvent } from "@/server/services/agenda.service";
import { createCase } from "@/server/services/case.service";
import { addCentralNoticeNote, centralCaseCard, centralNoticeCase, getCentralNotice, linkTreatmentToNotice } from "@/server/services/central-judicial.service";
import { createDeadline } from "@/server/services/deadline.service";
import { createTask } from "@/server/services/task.service";
import { makeOrgWithOwner } from "./helpers";

const today = todayYmd("America/Sao_Paulo");
const caseBase = { number: "", legacyNumber: "", title: "Maria x Empresa", area: "", court: "TJSP", courtUnit: "", courtState: "", subject: "", claimValue: "", status: "ACTIVE" as const, phase: "", distributedAt: "", confidential: false, notes: "", responsibleId: "", clientId: "", clientRole: "PLAINTIFF" as const };

describe("Central Judicial: tela da publicação e tratamentos", () => {
  let A: Awaited<ReturnType<typeof makeOrgWithOwner>>;
  let B: Awaited<ReturnType<typeof makeOrgWithOwner>>;
  let noticeId = "";
  let caseId = "";
  beforeAll(async () => {
    A = await makeOrgWithOwner("pub-A");
    B = await makeOrgWithOwner("pub-B");
    const kase = await createCase(A.ctx, caseBase);
    caseId = kase.id;
    const prof = await db.professionalIdentity.create({ data: { organizationId: A.org.id, name: "Talita Teste", oabNumber: "123456", oabUf: "SP" } });
    const n = await db.courtNotice.create({ data: { organizationId: A.org.id, source: "IMPORTED", sourceSystem: "djen", originKind: "DJEN_PUBLICATION", title: "Intimação", content: "Advogada TALITA TESTE (OAB 123456/SP): manifeste-se em 15 dias.", contentHash: `pub-${A.org.id}`, courtCode: "TJSP", publishedAt: new Date(`${today}T00:00:00Z`), receivedAt: new Date(`${today}T00:00:00Z`), professionalId: prof.id, caseId } });
    noticeId = n.id;
  });

  it("abre a publicação, marca a primeira leitura e mostra o nome pesquisado", async () => {
    const v = await getCentralNotice(A.ctx, noticeId);
    expect(v).toMatchObject({ tipo: "diario", divulgadoEm: today, caseId, pesquisado: { name: "Talita Teste", oabNumber: "123456", oabUf: "SP" } });
    expect((await db.courtNotice.findUniqueOrThrow({ where: { id: noticeId } })).firstViewedAt).not.toBeNull();
    await expect(getCentralNotice(B.ctx, noticeId)).rejects.toThrow(/não encontrada/);
    expect(await centralNoticeCase(A.ctx, noticeId)).toBe(caseId);
  });

  it("prazo, tarefa, audiência e comentário ficam ligados à publicação e aparecem no card do processo", async () => {
    const d = await createDeadline(A.ctx, { caseId, title: "Manifestação", kind: "Manifestação", startDate: "", days: "", countType: "", dueDate: "2027-01-29", internalDueDate: "", responsibleId: "", notes: "", calculationNote: "" });
    await linkTreatmentToNotice(A.ctx, noticeId, "deadline", d.id);
    const t = await createTask(A.ctx, { title: "Falar com a cliente", description: "", status: "TODO", priority: "NORMAL", dueDate: "", assigneeId: "", caseId, clientId: "" });
    await linkTreatmentToNotice(A.ctx, noticeId, "task", t.id);
    const e = await createEvent(A.ctx, { title: "Audiência de conciliação", kind: "HEARING", date: "2027-02-10", allDay: false, startTime: "14:00", endTime: "", location: "", description: "", caseId, clientId: "" });
    await linkTreatmentToNotice(A.ctx, noticeId, "event", e.id);
    await addCentralNoticeNote(A.ctx, noticeId, "Conferir com a cliente antes.");

    const v = await getCentralNotice(A.ctx, noticeId);
    expect(v.treatments.deadlines.map((x) => x.title)).toEqual(["Manifestação"]);
    expect(v.treatments.tasks.map((x) => x.title)).toEqual(["Falar com a cliente"]);
    expect(v.treatments.events.map((x) => x.kind)).toEqual(["HEARING"]);
    expect(v.treatments.notes[0]?.body).toBe("Conferir com a cliente antes.");

    const card = await centralCaseCard(A.ctx, caseId);
    expect(card?.deadlines.map((x) => x.title)).toContain("Manifestação");
    expect(card?.tasks.map((x) => x.title)).toContain("Falar com a cliente");
    expect(card?.events.map((x) => x.title)).toContain("Audiência de conciliação");
    expect(card?.history.length).toBeGreaterThan(0);
  });

  it("não liga item de outro escritório nem a publicação de outro escritório", async () => {
    const kaseB = await createCase(B.ctx, caseBase);
    const dB = await createDeadline(B.ctx, { caseId: kaseB.id, title: "Prazo B", kind: "", startDate: "", days: "", countType: "", dueDate: "2027-01-29", internalDueDate: "", responsibleId: "", notes: "", calculationNote: "" });
    await expect(linkTreatmentToNotice(A.ctx, noticeId, "deadline", dB.id)).rejects.toThrow(/não encontrado/);
    await expect(linkTreatmentToNotice(B.ctx, noticeId, "deadline", dB.id)).rejects.toThrow(/não encontrada/);
    await expect(addCentralNoticeNote(B.ctx, noticeId, "invasão")).rejects.toThrow(/não encontrada/);
    expect(await centralCaseCard(B.ctx, caseId)).toBeNull();
  });
});
