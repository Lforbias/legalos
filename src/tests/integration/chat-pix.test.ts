import { afterAll, beforeAll, describe, expect, it } from "vitest";
import QRCode from "qrcode";
import { db } from "@/lib/db/client";
import { addDays, todayYmd } from "@/lib/dates/ymd";
import { ConflictError, ForbiddenError } from "@/lib/permissions/check";
import { __clearItauTokenCache } from "@/lib/pix/itau";
import { totpCode, totpStep } from "@/lib/security/totp";
import { conversationPanel } from "@/server/services/chat-panel.service";
import { sendPixToConversation } from "@/server/services/chat-pix.service";
import { createAccount } from "@/server/services/finance.service";
import { saveItauPixConfig, setItauPixEnabled, setItauPixExpiration, __setItauPixCaForTests } from "@/server/services/fee-pix-itau.service";
import { confirmEnrollment, startEnrollment } from "@/server/services/mfa.service";
import { connectAccount, removeAccount } from "@/server/services/whatsapp-account.service";
import { handleWebhook } from "@/server/services/whatsapp-webhook.service";
import { getObjectStream } from "@/lib/storage/local-storage";
import { APP_SECRET, inbound, startFakeWhatsapp, WA_TOKEN } from "./fake-whatsapp";
import { startFakeItauPix } from "./fake-itau-pix";
import { addMember, META, makeOrgWithOwner } from "./helpers";

const wa = startFakeWhatsapp();
const itau = startFakeItauPix();
const saved = { ...process.env };
const PNID = "800900777";
const WAID = "5571955557777";
const TODAY = todayYmd("America/Sao_Paulo");

describe("Chat — enviar Pix (QR Code + Copia e Cola) pelo Financeiro da conversa", () => {
  let A: Awaited<ReturnType<typeof makeOrgWithOwner>>;
  let ana: Awaited<ReturnType<typeof addMember>>;
  let convId: string;
  let clientId: string;
  let otherClientId: string;
  let entryId: string;

  beforeAll(async () => {
    process.env.MFA_ENCRYPTION_KEY = Buffer.alloc(32, 9).toString("base64");
    process.env.CERT_ENCRYPTION_KEY = Buffer.alloc(32, 7).toString("base64");
    process.env.PIX_WEBHOOK_BASE_URL = "https://legalos.test";
    const url = await wa.start();
    Object.assign(process.env, { WHATSAPP_API_URL: url, WHATSAPP_APP_SECRET: APP_SECRET, WHATSAPP_VERIFY_TOKEN: "verifica-0123456789" });
    const urls = await itau.start();
    __setItauPixCaForTests(itau.ca);
    __clearItauTokenCache();
    A = await makeOrgWithOwner("chatpix-a");
    ana = await addMember(A.org.id, "ASSISTANT", "chatpix-ana");
    const s = await startEnrollment(A.owner.id, A.owner.email);
    await confirmEnrollment(A.owner.id, totpCode(s.secret, totpStep()), META);
    await connectAccount(A.ctx, { label: "Atendimento", phoneNumberId: PNID, token: WA_TOKEN });
    const b = inbound(PNID, { id: "wamid.PIX1", from: WAID, text: "Oi, me manda o Pix?", name: "Bruna Pix" });
    await handleWebhook(b.body, b.signature);
    convId = (await db.whatsappConversation.findFirstOrThrow({ where: { organizationId: A.org.id, waId: WAID } })).id;
    clientId = (await db.client.create({ data: { organizationId: A.org.id, type: "PERSON", name: "Bruna Pix", document: "52998224725" } })).id;
    otherClientId = (await db.client.create({ data: { organizationId: A.org.id, type: "PERSON", name: "Outro Cliente", document: "11144477735" } })).id;
    await db.whatsappConversation.update({ where: { id: convId }, data: { clientId } });
    entryId = (await db.financeEntry.create({ data: { organizationId: A.org.id, kind: "RECEIVABLE", type: "FEE", description: "Honorários iniciais", amount: "350.00", status: "OPEN", issueDate: new Date(`${TODAY}T00:00:00Z`), dueDate: new Date(`${addDays(TODAY, 5)}T00:00:00Z`), clientId } })).id;
    const acc = await createAccount(A.ctx, { name: "Itaú PJ", kind: "CHECKING", initialBalance: "", openingDate: "" });
    await saveItauPixConfig(A.ctx, { clientId: itau.creds.clientId, clientSecret: itau.creds.clientSecret, pixKey: "12345678000199", sandbox: false, accountId: acc.id, tokenUrl: urls.tokenUrl, apiUrl: urls.apiUrl, certPem: itau.client.cert, keyPem: itau.client.key });
  });
  afterAll(async () => {
    __setItauPixCaForTests(undefined);
    await removeAccount(A.ctx).catch(() => undefined);
    await db.whatsappAccount.deleteMany({ where: { organizationId: A.org.id } });
    await wa.stop();
    await itau.stop();
    process.env = { ...saved };
  });

  it("botão só aparece com o Pix Itaú ligado e para quem pode escrever no chat e no financeiro", async () => {
    expect((await conversationPanel(A.ctx, convId)).finance!.canSendPix).toBe(false);
    await expect(sendPixToConversation(A.ctx, convId, entryId)).rejects.toThrow(/desligad/);
    await setItauPixEnabled(A.ctx, true);
    expect((await conversationPanel(A.ctx, convId)).finance!.canSendPix).toBe(true);
    await expect(sendPixToConversation(ana.ctx, convId, entryId)).rejects.toBeInstanceOf(ForbiddenError);
  });

  it("gera o Pix com o prazo do painel e envia a imagem do QR Code e, depois, o Copia e Cola sozinho", async () => {
    await setItauPixExpiration(A.ctx, 3 * 3600);
    const r = await sendPixToConversation(A.ctx, convId, entryId);
    expect(r).toMatchObject({ created: true, status: "SENT" });
    const charge = await db.feePixCharge.findUniqueOrThrow({ where: { id: r.chargeId } });
    expect(charge.status).toBe("PENDING");
    expect(itau.cobs.get(charge.txid)!.body).toMatchObject({ calendario: { expiracao: 10800 }, valor: { original: "350.00" } });

    const out = await db.whatsappMessage.findMany({ where: { conversationId: convId, direction: "OUT" }, orderBy: { createdAt: "asc" } });
    const img = out.at(-2)!;
    const txt = out.at(-1)!;
    expect(img).toMatchObject({ type: "image", mediaMime: "image/png", mediaName: "pix.png", status: "SENT" });
    expect(img.body).toContain("Pix de R$ 350,00 — Honorários iniciais");
    expect(img.body).toMatch(/Válido até \d{2}\/\d{2}\/\d{4}/);
    expect(txt).toMatchObject({ type: "text", body: charge.pixCopiaECola, status: "SENT" });

    // a imagem enviada é um QR Code legível com exatamente o Copia e Cola do Itaú
    const sent = Buffer.from(await new Response(await getObjectStream(img.mediaKey!)).arrayBuffer());
    expect(sent.subarray(0, 8).toString("hex")).toBe("89504e470d0a1a0a");
    expect(sent.equals(await QRCode.toBuffer(charge.pixCopiaECola, { type: "png", errorCorrectionLevel: "M", margin: 2, width: 480 }))).toBe(true);

    const log = await db.auditLog.findFirst({ where: { organizationId: A.org.id, action: "whatsapp.send_pix", resourceId: entryId } });
    expect(log?.metadata).toMatchObject({ conversationId: convId, chargeId: charge.id, created: true });
  });

  it("enviar de novo reaproveita o Pix em aberto (não cria outra cobrança no Itaú)", async () => {
    const before = itau.cobs.size;
    const r = await sendPixToConversation(A.ctx, convId, entryId);
    expect(r.created).toBe(false);
    expect(itau.cobs.size).toBe(before);
    expect(await db.feePixCharge.count({ where: { entryId } })).toBe(1);
  });

  it("recusa lançamento de outro cliente e conversa sem cliente vinculado", async () => {
    const other = await db.financeEntry.create({ data: { organizationId: A.org.id, kind: "RECEIVABLE", type: "FEE", description: "Do outro", amount: "90.00", status: "OPEN", issueDate: new Date(`${TODAY}T00:00:00Z`), dueDate: new Date(`${TODAY}T00:00:00Z`), clientId: otherClientId } });
    await expect(sendPixToConversation(A.ctx, convId, other.id)).rejects.toThrow(/outro cliente/);
    await db.whatsappConversation.update({ where: { id: convId }, data: { clientId: null } });
    await expect(sendPixToConversation(A.ctx, convId, entryId)).rejects.toBeInstanceOf(ConflictError);
    await db.whatsappConversation.update({ where: { id: convId }, data: { clientId } });
  });
});
