import { beforeAll, describe, expect, it, vi, afterAll } from "vitest";

const zap = vi.hoisted(() => {
  process.env.LEGALOS_MCP_SEND = "1";
  return [] as { waId: string; body: string }[];
});
vi.mock("@/lib/whatsapp/qr/live", async (orig) => ({
  ...await orig<typeof import("@/lib/whatsapp/qr/live")>(),
  enqueueSend: async (_id: string, fn: (s: unknown) => Promise<unknown>) =>
    fn({ sendText: async (waId: string, body: string) => (zap.push({ waId, body }), "msg-1"), sendMedia: async () => "m" }),
}));

import { db } from "@/lib/db/client";
import { __setChatEmailDriverForTests } from "@/lib/mail/chat-email-transport";
import { totpCode, totpStep } from "@/lib/security/totp";
import { saveEmailAccount, setEmailEnabled, emailInbox } from "@/server/services/chat-email.service";
import { confirmEnrollment, startEnrollment } from "@/server/services/mfa.service";
import { callTool, type Origin, type ToolScope } from "@/server/services/rute-tools.service";
import { makeOrgWithOwner, META } from "./helpers";

const scopes = new Set<ToolScope>(["read", "propose", "execute"]);
const mcp: Origin = { via: "MCP", connection: "teste", provider: "teste" };
const mails: { to: string; subject: string; text: string }[] = [];
const savedKey = process.env.MFA_ENCRYPTION_KEY;

describe("Envios pelo conector (e-mail e WhatsApp)", () => {
  let A: Awaited<ReturnType<typeof makeOrgWithOwner>>;
  let B: typeof A;
  let clientId = "";
  beforeAll(async () => {
    process.env.MFA_ENCRYPTION_KEY = Buffer.alloc(32, 7).toString("base64");
    A = await makeOrgWithOwner("msg-a");
    B = await makeOrgWithOwner("msg-b");
    await db.ruteSettings.upsert({ where: { organizationId: A.org.id }, create: { organizationId: A.org.id, mcpEnabled: true }, update: { mcpEnabled: true } });
    await db.ruteSettings.upsert({ where: { organizationId: B.org.id }, create: { organizationId: B.org.id, mcpEnabled: true }, update: { mcpEnabled: true } });
    clientId = (await db.client.create({ data: { organizationId: A.org.id, type: "PERSON", name: "Cliente Teste", phone: "+55 11 95555-0009", email: "cliente@example.test" } })).id;
    await db.whatsappAccount.create({ data: { organizationId: A.org.id, label: "QR", provider: "QR", riskAckAt: new Date(), isPrimary: true, enabled: true } });
    const m = await startEnrollment(A.owner.id, A.owner.email);
    await confirmEnrollment(A.owner.id, totpCode(m.secret, totpStep()), META);
    __setChatEmailDriverForTests({ verify: async () => {}, receive: async () => ({ validity: "1", messages: [], lastUid: 0, skipped: 0 }), send: async (_c, i) => { mails.push(i); } });
    await saveEmailAccount(A.ctx, { address: "escritorio@example.test", imapHost: "imap.example.test", smtpHost: "smtp.example.test", smtpPort: 465, username: "escritorio@example.test", password: "senha-de-aplicativo-teste" });
    await setEmailEnabled(A.ctx, true);
  });
  afterAll(async () => {
    await db.$executeRaw`UPDATE chat_email_accounts SET enabled=false WHERE organization_id=${A.org.id}::uuid`;
    __setChatEmailDriverForTests(undefined);
    process.env.MFA_ENCRYPTION_KEY = savedKey;
  });

  it("envia WhatsApp e e-mail para o contato do cadastro", async () => {
    const w = await callTool(A.ctx, scopes, mcp, "enviar_whatsapp", { clientId, text: "Olá, segue o aviso." });
    expect(w.ok, w.text).toBe(true);
    expect(zap).toHaveLength(1);
    expect(zap[0]!.waId).toBe("5511955550009");
    const e = await callTool(A.ctx, scopes, mcp, "enviar_email", { clientId, subject: "Documentos", text: "Segue o pedido de documentos." });
    expect(e.ok, e.text).toBe(true);
    expect(mails[0]).toMatchObject({ to: "cliente@example.test", subject: "Documentos" });
    // resposta no mesmo atendimento, sem depender do cadastro
    const id = (await emailInbox(A.ctx))[0]!.id;
    expect((await callTool(A.ctx, scopes, mcp, "enviar_email", { conversationId: id, text: "Complementando." })).ok).toBe(true);
    expect(mails).toHaveLength(2);
  });

  it("não envia sem permissão de execução, fora do MCP ou para outro escritório", async () => {
    const before = [zap.length, mails.length];
    const args = { clientId, text: "Não deve sair." };
    expect((await callTool(A.ctx, new Set<ToolScope>(["read", "propose"]), mcp, "enviar_whatsapp", args)).ok).toBe(false);
    for (const via of ["ASSISTANT", "WHATSAPP", "API"] as const) expect((await callTool(A.ctx, scopes, { ...mcp, via }, "enviar_whatsapp", args)).ok).toBe(false);
    expect((await callTool(B.ctx, scopes, mcp, "enviar_whatsapp", args)).ok).toBe(false);
    expect((await callTool(B.ctx, scopes, mcp, "enviar_email", { ...args, subject: "x" })).ok).toBe(false);
    expect((await callTool(A.ctx, scopes, mcp, "enviar_whatsapp", { text: "sem destino" })).ok).toBe(false);
    expect([zap.length, mails.length]).toEqual(before);
  });
});
