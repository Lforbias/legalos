import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { db } from "@/lib/db/client";
import { todayYmd, ymdToDate, addDays } from "@/lib/dates/ymd";
import { ForbiddenError, NotFoundError, ValidationError } from "@/lib/permissions/check";
import { listActivities } from "@/server/services/activity.service";
import { addClientMemo, listClientMemos, memoRecipients } from "@/server/services/client-memo.service";
import { exportList } from "@/server/services/export.service";
import { accountantPackage } from "@/server/services/ledger.service";
import { addMember, makeOrgWithOwner } from "./helpers";

const tz = "America/Sao_Paulo";
const today = todayYmd(tz);

describe("pacote 3 — recados, agenda com cliente e exportações", () => {
  let A: Awaited<ReturnType<typeof makeOrgWithOwner>>;
  let B: Awaited<ReturnType<typeof makeOrgWithOwner>>;
  let ana: Awaited<ReturnType<typeof addMember>>;
  let maria: string;

  beforeAll(async () => {
    A = await makeOrgWithOwner("p3-a");
    B = await makeOrgWithOwner("p3-b");
    ana = await addMember(A.org.id, "ASSISTANT", "p3-ana");
    maria = (await db.client.create({ data: { organizationId: A.org.id, type: "PERSON", name: "Maria da Silva", phone: "71955550001", document: "12345678909" } })).id;
    const secret = (await db.case.create({ data: { organizationId: A.org.id, title: "Sigiloso", confidential: true, createdById: A.owner.id, members: { create: { organizationId: A.org.id, userId: A.owner.id, role: "RESPONSIBLE" } } } })).id;
    await db.caseParty.create({ data: { organizationId: A.org.id, caseId: secret, clientId: maria, role: "PLAINTIFF", name: "Maria da Silva", isOurClient: true } });
    await db.agendaEvent.create({ data: { organizationId: A.org.id, title: "Reunião", kind: "MEETING", clientId: maria, startsAt: new Date(), createdById: A.owner.id } });
    await db.agendaEvent.create({ data: { organizationId: A.org.id, title: "Audiência sigilosa", kind: "HEARING", caseId: secret, startsAt: new Date(), createdById: A.owner.id } });
    await db.financeEntry.create({ data: { organizationId: A.org.id, kind: "RECEIVABLE", type: "FEE", description: "Honorários", amount: "500.00", issueDate: ymdToDate(addDays(today, -10)), dueDate: ymdToDate(addDays(today, -1)), clientId: maria } });
  });
  afterAll(async () => {
    await db.$disconnect();
  });

  it("anota o recado, avisa o destinatário e isola por escritório", async () => {
    await addClientMemo(A.ctx, maria, { body: "Ligou sobre a audiência", recipientId: ana.ctx.userId });
    const [m] = await listClientMemos(A.ctx, maria);
    expect(m!.body).toBe("Ligou sobre a audiência");
    expect(await db.notification.count({ where: { userId: ana.ctx.userId, kind: "client.memo" } })).toBe(1);
    await expect(addClientMemo(A.ctx, maria, { body: "x y", recipientId: B.owner.id })).rejects.toBeInstanceOf(ValidationError);
    await expect(listClientMemos(B.ctx, maria)).rejects.toBeInstanceOf(NotFoundError);
    await expect(addClientMemo({ ...ana.ctx, permissions: new Set(["clients:read"] as const) }, maria, { body: "oi oi", recipientId: A.owner.id })).rejects.toBeInstanceOf(ForbiddenError);
  });

  it("não sugere o responsável de processo sigiloso a quem não o vê", async () => {
    expect((await memoRecipients(ana.ctx, maria)).suggested).toBe("");
  });

  it("agenda traz cliente e telefone de reunião, só para as telas e sem furar o sigilo", async () => {
    const r = await listActivities(ana.ctx, { from: today, to: today }, { withClient: true });
    const meeting = r.items.find((i) => i.title === "Reunião")!;
    expect(meeting.clientName).toBe("Maria da Silva");
    expect(meeting.clientPhone).toBe("71955550001");
    expect(r.items.some((i) => i.title === "Audiência sigilosa")).toBe(false);
    expect((await listActivities(A.ctx, { from: today, to: today })).items[0]!.clientName).toBeUndefined();
  });

  it("planilha com rótulos em português e pacote do contador com o cliente", async () => {
    const t = await exportList(A.ctx, "lancamentos");
    expect(t.rows[0]).toEqual(expect.arrayContaining(["Honorários", "Vencido"]));
    const p = await accountantPackage(A.ctx, today.slice(0, 7));
    expect(p.files["titulos-em-aberto.csv"]).toContain("Maria da Silva;123.456.789-09");
  });
});
