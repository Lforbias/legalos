import { beforeAll, describe, expect, it, vi } from "vitest";

const sent: { to: string; body: string }[] = [];
vi.mock("@/server/services/whatsapp-transport", () => ({
  getTransport: async () => ({ provider: "QR", accountId: "acc", sendText: async (to: string, body: string) => { sent.push({ to, body }); return `qr:acc:${sent.length}`; }, sendFile: async () => "x" }),
}));

import { db } from "@/lib/db/client";
import { ValidationError } from "@/lib/permissions/check";
import { ingestCommunication } from "@/server/judicial/communication-ingest";
import { handleNoticeReply, isNoticeAskEcho, saveWhatsappNoticePrefs, sendNoticeAsk } from "@/server/services/notice-whatsapp.service";
import { makeOrgWithOwner } from "./helpers";

const CNJ = "1000999-43.2026.5.02.0001";
const PHONE = "5511987654321";

describe("tratar publicação pelo WhatsApp (envio simulado)", () => {
  let A: Awaited<ReturnType<typeof makeOrgWithOwner>>;
  let n1: string;
  let n2: string;
  const now = new Date("2026-11-09T15:00:00Z");
  const notice = async (id: string, content: string) => (await ingestCommunication(A.ctx, { origin: "DJEN_PUBLICATION", sourceSystem: "djen", officialId: id, courtCode: "TRT2", cnj: CNJ, kind: "INTIMACAO", title: "Intimação (DJEN)", content, publishedOn: "2026-11-06", orgao: null, classe: null, link: null, cancelled: false, rawHash: id }, { receivedOn: "2026-11-06", header: "" })).noticeId!;

  beforeAll(async () => {
    A = await makeOrgWithOwner("nw");
    const c = await db.case.create({ data: { organizationId: A.org.id, title: "Maria x Banco", number: CNJ, createdById: A.ctx.userId } });
    await db.caseMember.create({ data: { organizationId: A.org.id, caseId: c.id, userId: A.ctx.userId, role: "RESPONSIBLE" } });
    n1 = await notice("nw-1", "Intime-se a reclamante para manifestar-se sobre o laudo pericial no prazo de 5 dias.");
    n2 = await notice("nw-2", "Intime-se a parte para, querendo, apresentar contrarrazões ao recurso ordinário no prazo legal de 8 dias.");
  });

  it("valida o celular", async () => {
    await expect(saveWhatsappNoticePrefs(A.ctx, { phone: "123", enabled: true })).rejects.toBeInstanceOf(ValidationError);
    await expect(saveWhatsappNoticePrefs(A.ctx, { phone: "", enabled: true })).rejects.toBeInstanceOf(ValidationError);
    expect(await saveWhatsappNoticePrefs(A.ctx, { phone: "(11) 98765-4321", enabled: true })).toMatchObject({ whatsappNotices: true });
  });

  it("envia a publicação com sugestão e código; não repete", async () => {
    expect(await sendNoticeAsk(A.org.id, n1, A.ctx.userId, now)).toBe("SENT");
    expect(await sendNoticeAsk(A.org.id, n1, A.ctx.userId, now)).toBe("SKIPPED");
    const body = sent.at(-1)!.body;
    expect(body).toMatch(/Processo 1000999-43\.2026\.5\.02\.0001/);
    expect(body).toMatch(/5 dias úteis/);
    expect(body).toMatch(/Responda \*OK [A-Z0-9]{3}\*/);
    expect(await isNoticeAskEcho("qr:acc:1")).toBe(true);
  });

  it("de outro número não é resposta; OK sem código com duas pendentes pede o código", async () => {
    expect(await handleNoticeReply(A.org.id, "acc", "5521999990000", "ok", now)).toBe(false);
    await sendNoticeAsk(A.org.id, n2, A.ctx.userId, now);
    const before = sent.length;
    expect(await handleNoticeReply(A.org.id, "acc", PHONE, "ok", now)).toBe(true);
    expect(sent.at(-1)!.body).toMatch(/2 publicações esperando resposta/);
    expect(sent.length).toBe(before + 1);
  });

  it("OK com código cria e valida o prazo; NÃO deixa para depois", async () => {
    const a1 = await db.noticeWhatsappAsk.findFirstOrThrow({ where: { noticeId: n1 } });
    expect(await handleNoticeReply(A.org.id, "acc", PHONE, `Ok ${a1.code.toLowerCase()}`, now)).toBe(true);
    const done = await db.noticeWhatsappAsk.findUniqueOrThrow({ where: { id: a1.id } });
    expect(done.status).toBe("APPROVED");
    const d = await db.deadline.findUniqueOrThrow({ where: { id: done.deadlineId! } });
    expect(d).toMatchObject({ status: "VALIDATED", sourceNoticeId: n1, responsibleId: A.ctx.userId });
    expect(sent.at(-1)!.body).toMatch(/Prazo criado e validado/);
    expect(await isNoticeAskEcho(`qr:acc:${sent.length}`)).toBe(true);

    const a2 = await db.noticeWhatsappAsk.findFirstOrThrow({ where: { noticeId: n2 } });
    expect(await handleNoticeReply(A.org.id, "acc", PHONE, `não ${a2.code}`, now)).toBe(true);
    expect((await db.noticeWhatsappAsk.findUniqueOrThrow({ where: { id: a2.id } })).status).toBe("REJECTED");
    expect(await db.deadline.count({ where: { sourceNoticeId: n2 } })).toBe(0);
  });
});
