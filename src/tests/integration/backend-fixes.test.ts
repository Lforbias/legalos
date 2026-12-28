import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

const sent: { to: string; body: string }[] = [];
vi.mock("server-only", () => ({}));
vi.mock("@/server/services/whatsapp-transport", () => ({
  getTransport: async () => ({ provider: "QR", accountId: "acc", sendText: async (to: string, body: string) => { sent.push({ to, body }); return `qr:fix:${sent.length}`; }, sendFile: async () => "x" }),
}));
const boom = vi.hoisted(() => ({ blocked: false, calc: false }));
vi.mock("@/server/services/chat-contact-control.service", async (load) => {
  const real = await load<typeof import("@/server/services/chat-contact-control.service")>();
  return { ...real, chatContactBlocked: async (...a: Parameters<typeof real.chatContactBlocked>) => { if (boom.blocked) throw new Error("falha no meio"); return real.chatContactBlocked(...a); } };
});
vi.mock("@/server/audience/tools", async (load) => {
  const real = await load<typeof import("@/server/audience/tools")>();
  return { ...real, calculatePublic: (i: unknown) => { if (boom.calc) throw new TypeError("segredo interno da tabela x"); return real.calculatePublic(i); } };
});

import { db } from "@/lib/db/client";
import { publicUrl } from "@/lib/audience/policy";
import { ingestCommunication } from "@/server/judicial/communication-ingest";
import { runJudicialAlerts } from "@/server/services/judicial-alerts.service";
import { registerClient } from "@/server/services/mcp-auth.service";
import { handleNoticeReply, saveWhatsappNoticePrefs, sendNoticeAsk } from "@/server/services/notice-whatsapp.service";
import { ingestMessage } from "@/server/services/whatsapp-ingest.service";
import { POST as audiencePost } from "@/app/api/audience/[...path]/route";
import { addMember, makeOrgWithOwner } from "./helpers";

const CNJ = "1000999-43.2026.5.02.0001";
const now = new Date("2026-11-09T15:00:00Z");

describe("correções de back-end", () => {
  let A: Awaited<ReturnType<typeof makeOrgWithOwner>>;
  let lawyer: Awaited<ReturnType<typeof addMember>>;
  let caseId: string;
  const content = "Intime-se a reclamante para manifestar-se sobre o laudo pericial no prazo de 5 dias.";
  const official = async (id: string, sourceSystem: "djen" | "pje") => (await ingestCommunication(A.ctx, { origin: sourceSystem === "djen" ? "DJEN_PUBLICATION" : "PRIVATE_COMMUNICATION", sourceSystem, officialId: id, courtCode: "TRT2", cnj: CNJ, kind: "INTIMACAO", title: `Intimação ${id}`, content: `${content} (${id})`, publishedOn: "2026-11-06", orgao: null, classe: null, link: null, cancelled: false, rawHash: id } as never, { receivedOn: "2026-11-06", header: "" })).noticeId!;

  beforeAll(async () => {
    A = await makeOrgWithOwner("fix");
    lawyer = await addMember(A.org.id, "LAWYER", "fix-law");
    const c = await db.case.create({ data: { organizationId: A.org.id, title: "Maria x Banco", number: CNJ, createdById: A.ctx.userId } });
    caseId = c.id;
    await db.caseMember.create({ data: { organizationId: A.org.id, caseId, userId: lawyer.ctx.userId, role: "RESPONSIBLE" } });
    await saveWhatsappNoticePrefs(A.ctx, { phone: "(11) 98765-4321", enabled: true });
    await saveWhatsappNoticePrefs(lawyer.ctx, { phone: "(11) 97777-6666", enabled: true });
  });

  // Os arquivos de integração dividem o banco: não deixar número, conversa nem credencial de mentira para os outros testes.
  afterAll(async () => {
    await db.whatsappAccount.deleteMany({ where: { organizationId: A.org.id } });
    await db.mcpOAuthToken.deleteMany({ where: { organizationId: A.org.id } });
  });

  it("sem data real de publicação/intimação não há sugestão nem OK", async () => {
    const n = await db.courtNotice.create({ data: { organizationId: A.org.id, caseId, title: "Publicação manual", content, receivedAt: now, contentHash: "fix-manual" } });
    expect(await sendNoticeAsk(A.org.id, n.id, A.ctx.userId, now)).toBe("SENT");
    expect(sent.at(-1)!.body).toMatch(/Sem data confirmada/);
    expect(sent.at(-1)!.body).not.toMatch(/Responda \*OK/);
    const ask = await db.noticeWhatsappAsk.findFirstOrThrow({ where: { noticeId: n.id } });
    expect(ask).toMatchObject({ status: "INFO", dueDate: null, startDate: null });
  });

  it("o mesmo prazo não é criado duas vezes, nem por outro responsável nem pela outra via", async () => {
    const djen = await official("fix-djen", "djen");
    const pje = await official("fix-pje", "pje");
    const ok = async (noticeId: string, userId: string, phone: string) => {
      await sendNoticeAsk(A.org.id, noticeId, userId, now);
      const ask = await db.noticeWhatsappAsk.findFirstOrThrow({ where: { noticeId, userId } });
      await handleNoticeReply(A.org.id, "acc", phone, `OK ${ask.code}`, now);
      return db.noticeWhatsappAsk.findUniqueOrThrow({ where: { id: ask.id } });
    };
    expect((await ok(djen, A.ctx.userId, "5511987654321")).status).toBe("APPROVED");
    expect((await ok(djen, lawyer.ctx.userId, "5511977776666")).status).toBe("DUPLICATE");
    expect(sent.at(-1)!.body).toMatch(/já existe/);
    expect((await ok(pje, A.ctx.userId, "5511987654321")).status).toBe("DUPLICATE");
    expect(await db.deadline.count({ where: { caseId } })).toBe(1);
  });

  it("responsável suspenso não recebe; sem responsável ativo, avisa quem administra", async () => {
    await db.membership.update({ where: { id: lawyer.membership.id }, data: { status: "SUSPENDED" } });
    await db.case.update({ where: { id: caseId }, data: { createdById: lawyer.ctx.userId } });
    const n = await db.courtNotice.create({ data: { organizationId: A.org.id, caseId, title: "Depois da saída", content: "x", receivedAt: new Date(), contentHash: "fix-orfa", sourceSystem: "djen" } });
    await runJudicialAlerts(new Date());
    const got = await db.notification.findMany({ where: { organizationId: A.org.id, kind: "judicial.notice", link: { endsWith: n.id } } });
    expect(got.map((g) => g.userId)).toEqual([A.ctx.userId]);
    expect(got[0]!.body).toMatch(/sem responsável ativo/);
  });

  it("mensagem que falha no meio é retomada no reenvio, sem duplicar", async () => {
    const acc = await db.whatsappAccount.create({ data: { organizationId: A.org.id, label: "Teste", phoneNumberId: "990011", tokenEnc: "x" } });
    const m = { waMessageId: "fix-msg-1", waId: "5571999990000", contactName: "Cliente", type: "text", text: "Olá", timestamp: new Date(), fromMe: false, media: null };
    const conv = () => db.whatsappConversation.findUniqueOrThrow({ where: { accountId_waId: { accountId: acc.id, waId: m.waId } } });
    boom.blocked = true;
    await expect(ingestMessage(acc, m)).rejects.toThrow("falha no meio");
    boom.blocked = false;
    expect((await db.whatsappMessage.findFirstOrThrow({ where: { waMessageId: m.waMessageId } })).ingestPending).toMatchObject({ created: true, counted: true });
    await ingestMessage(acc, m);
    await ingestMessage(acc, m);
    expect((await conv()).unreadCount).toBe(1);
    expect(await db.whatsappMessage.count({ where: { waMessageId: m.waMessageId } })).toBe(1);
    expect((await db.whatsappMessage.findFirstOrThrow({ where: { waMessageId: m.waMessageId } })).ingestPending).toBeNull();
  });

  it("cadastro OAuth: cliente antigo sem uso é apagado; o usado fica", async () => {
    const old = new Date(Date.now() - 48 * 3600_000);
    await db.mcpOAuthClient.create({ data: { clientId: "mcpc_semuso", name: "x", redirectUris: ["https://claude.ai/cb"], createdAt: old } });
    await db.mcpOAuthClient.create({ data: { clientId: "mcpc_usado", name: "y", redirectUris: ["https://claude.ai/cb"], createdAt: old } });
    await db.mcpOAuthToken.create({ data: { organizationId: A.org.id, userId: A.ctx.userId, clientId: "mcpc_usado", clientName: "y", scopes: ["mcp:read"], accessHash: "fix-a", refreshHash: "fix-r", accessExpiresAt: old, refreshExpiresAt: old } });
    await registerClient({ redirect_uris: ["https://claude.ai/cb"] }, "203.0.113.9");
    const ids = (await db.mcpOAuthClient.findMany({ select: { clientId: true } })).map((c) => c.clientId);
    expect(ids).toContain("mcpc_usado");
    expect(ids).not.toContain("mcpc_semuso");
  });

  it("/api/audience não devolve erro interno ao visitante", async () => {
    boom.calc = true;
    const origin = new URL(publicUrl()).origin;
    const res = await audiencePost(new Request(`${origin}/api/audience/calculate`, { method: "POST", headers: { origin }, body: "{}" }), { params: Promise.resolve({ path: ["calculate"] }) });
    boom.calc = false;
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: "Não foi possível concluir agora." });
  });
});
