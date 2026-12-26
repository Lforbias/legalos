/** Histórico do celular: fila gravada, arquivo recuperável, sem duplicar com a planilha e resposta ao pedido. Driver falso. */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { db } from "@/lib/db/client";
import { totpCode, totpStep } from "@/lib/security/totp";
import { setQrDriver } from "@/lib/whatsapp/qr";
import { fakeDriver, fakeQr } from "@/lib/whatsapp/qr/fake-driver";
import { liveSessions } from "@/lib/whatsapp/qr/live";
import type { QrInbound } from "@/lib/whatsapp/qr/types";
import { confirmEnrollment, startEnrollment } from "@/server/services/mfa.service";
import { openConversation } from "@/server/services/whatsapp.service";
import { importHistoryCsv } from "@/server/services/whatsapp-history-import.service";
import { openText } from "@/server/services/whatsapp-history-queue";
import { retryMedia } from "@/server/services/whatsapp-media.service";
import { connectQr, olderRequestStatus, requestOlderFromPhone, startQrSession, stopQrSession } from "@/server/services/whatsapp-qr.service";
import { makeOrgWithOwner, META } from "./helpers";

const saved = { ...process.env };
const old = new Date("2026-03-10T15:00:00-03:00");

describe("WhatsApp: histórico do celular", () => {
  let A: Awaited<ReturnType<typeof makeOrgWithOwner>>;
  let accountId: string;
  let n = 0;
  const chat = () => `55719${String(70000000 + ++n)}`;
  const msg = (id: string, to: string, over: Partial<QrInbound> = {}): QrInbound => ({ id, chat: to, fromMe: false, name: "Contato", text: id, timestamp: old, media: null, ...over });
  const file = (ref: string | undefined, download: () => Promise<Buffer> = async () => Buffer.from("x")) => ({ kind: "document" as const, mime: "application/pdf", filename: "rg.pdf", ref, download });
  const emit = (messages: QrInbound[], onDemand?: { requestId: string | null }) => fakeQr.emit(accountId, { type: "history", messages, ...(onDemand ? { onDemand } : {}) });
  const settle = async () => {
    await new Promise((r) => setTimeout(r, 30));
    const live = liveSessions.get(accountId)!;
    await live.events;
    await live.history;
    await live.media;
  };
  const session = () => liveSessions.get(accountId)!.session!;
  const rows = (waId: string) => db.whatsappMessage.findMany({ where: { conversation: { accountId, waId } }, orderBy: [{ createdAt: "asc" }, { id: "asc" }] });
  const queued = () => db.whatsappHistoryQueue.findMany({ where: { accountId } });
  const connected = async () => {
    await vi.waitFor(() => expect(liveSessions.get(accountId)?.session).toBeTruthy());
    fakeQr.emit(accountId, { type: "open", phone: "5571999990000" });
    await settle();
  };
  /** O processo morre com a fila no meio: some a memória, fica o banco. */
  const crash = () => {
    const live = liveSessions.get(accountId)!;
    live.stopped = true;
    if (live.syncTimer) clearInterval(live.syncTimer);
    if (live.workTimer) clearInterval(live.workTimer);
    liveSessions.delete(accountId);
  };

  beforeAll(async () => {
    process.env.MFA_ENCRYPTION_KEY = Buffer.alloc(32, 9).toString("base64");
    process.env.CERT_ENCRYPTION_KEY = Buffer.alloc(32, 7).toString("base64");
    process.env.WHATSAPP_MEDIA_TIMEOUT_MS = "300";
    setQrDriver(fakeDriver);
    fakeQr.reset();
    A = await makeOrgWithOwner("historico");
    const s = await startEnrollment(A.owner.id, A.owner.email);
    await confirmEnrollment(A.owner.id, totpCode(s.secret, totpStep()), META);
    accountId = (await connectQr(A.ctx, { label: "Atendimento", riskAck: true })).id;
    await connected();
  });
  afterAll(async () => {
    await stopQrSession(accountId, { logout: false });
    await db.whatsappAccount.deleteMany({ where: { organizationId: A.org.id } });
    setQrDriver(null);
    process.env = { ...saved };
  });

  it("fila: o que não foi processado antes do reinício entra depois dele", async () => {
    const to = chat();
    emit(Array.from({ length: 150 }, (_, i) => msg(`fila${i}`, to, { timestamp: new Date(old.getTime() + i * 1000) })));
    await vi.waitFor(async () => expect((await queued()).length).toBeGreaterThan(0), { interval: 5 });
    crash();
    await new Promise((r) => setTimeout(r, 200));
    const before = (await rows(to)).length;
    expect(before).toBeLessThan(150);
    await startQrSession(accountId);
    await connected();
    expect(await rows(to)).toHaveLength(150);
    expect(await queued()).toEqual([]);
  });

  it("fila: conteúdo cifrado; falha fica gravada e é tentada de novo", async () => {
    const to = chat();
    const spy = vi.spyOn(db, "$transaction").mockRejectedValueOnce(new Error("banco fora"));
    emit([msg("falha1", to, { text: "segredo" })]);
    await settle();
    spy.mockRestore();
    const [row] = await queued();
    expect(row).toMatchObject({ attempts: 1, chat: to });
    expect(row!.payloadEnc).not.toContain("segredo");
    expect(openText(row!.payloadEnc)).toContain("segredo");
    await db.whatsappHistoryQueue.updateMany({ where: { accountId }, data: { nextAt: new Date(0) } });
    fakeQr.emit(accountId, { type: "open", phone: null });
    await settle();
    expect(await rows(to)).toHaveLength(1);
    expect(await queued()).toEqual([]);
  });

  it("arquivo: download travado não segura as mensagens seguintes", async () => {
    const to = chat();
    session().downloadMedia = () => new Promise<Buffer>(() => {});
    emit([msg("trava", to, { text: null, media: file("R1") }), msg("depois", to, { timestamp: new Date(old.getTime() + 1000) })]);
    await liveSessions.get(accountId)!.history.then(() => new Promise((r) => setTimeout(r, 30)));
    await liveSessions.get(accountId)!.history;
    expect((await rows(to)).map((m) => m.body)).toEqual([null, "depois"]);
    await settle();
    const [first] = await rows(to);
    expect(first).toMatchObject({ mediaKey: null, mediaAttempts: 1 });
    expect(first!.mediaRef).toBeTruthy();
  });

  it("arquivo: aparece como pendente e a equipe consegue baixar, inclusive após reiniciar", async () => {
    const to = chat();
    session().downloadMedia = async () => { throw new Error("celular offline"); };
    emit([msg("doc", to, { text: null, media: file("R2") })]);
    await settle();
    const [m] = await rows(to);
    const view = (await openConversation(A.ctx, m!.conversationId)).messages[0]!;
    expect(view).toMatchObject({ hasMedia: false, mediaPending: true });
    await expect(retryMedia(A.ctx, m!.id)).rejects.toThrow("Ainda não foi possível baixar");
    crash();
    await startQrSession(accountId);
    await connected();
    const asked: string[] = [];
    session().downloadMedia = async (ref) => { asked.push(ref); return Buffer.from("veio"); };
    await retryMedia(A.ctx, m!.id);
    expect(asked).toEqual(["R2"]);
    expect((await rows(to))[0]).toMatchObject({ mediaRef: null, mediaSize: 4, error: null });
    expect((await rows(to))[0]!.mediaKey).toBeTruthy();
    const other = await makeOrgWithOwner("historico-b");
    await expect(retryMedia(other.ctx, m!.id)).rejects.toThrow("não encontrado");
  });

  it("arquivo: quando o celular manda a mensagem de novo, renova os dados e recupera", async () => {
    const to = chat();
    session().downloadMedia = async () => { throw new Error("expirou"); };
    emit([msg("velho", to, { text: null, media: file("antigo") })]);
    await settle();
    session().downloadMedia = async (ref) => Buffer.from(ref);
    emit([msg("velho", to, { text: null, media: file("novo") })], { requestId: null });
    await settle();
    const [m, ...rest] = await rows(to);
    expect(rest).toEqual([]);
    expect(m).toMatchObject({ mediaSize: 4, mediaRef: null });
  });

  it("planilha antes, celular depois: não duplica e passa a ter o identificador do WhatsApp", async () => {
    const to = chat();
    const csv = `Número,Nome,Data,Direção,Mensagem\n${to},Contato,10-03-2026 15:00:00,recebida,Bom dia doutora\n${to},Contato,10-03-2026 15:00:20,recebida,ok\n${to},Contato,10-03-2026 15:00:40,recebida,ok`;
    await importHistoryCsv(A.ctx, { accountId, csv, dryRun: false });
    emit([msg("c1", to, { text: "Bom dia doutora", timestamp: new Date(old.getTime() + 3000) }), msg("c2", to, { text: "ok", timestamp: new Date(old.getTime() + 20_000) }), msg("c3", to, { text: "ok", timestamp: new Date(old.getTime() + 40_000) }), msg("c4", to, { text: "ok", timestamp: new Date(old.getTime() + 3_600_000) })]);
    await settle();
    const all = await rows(to);
    expect(all.map((m) => m.waMessageId!.split(":").at(-1))).toEqual(["c1", "c2", "c3", "c4"]);
    // reimportar a mesma planilha continua não duplicando
    expect((await importHistoryCsv(A.ctx, { accountId, csv, dryRun: true })).messages).toEqual({ new: 0, existing: 3 });
    await importHistoryCsv(A.ctx, { accountId, csv, dryRun: false });
    expect(await rows(to)).toHaveLength(4);
  });

  it("celular antes, planilha depois: não duplica; mensagem só da planilha entra", async () => {
    const to = chat();
    emit([msg("p1", to, { text: "Bom dia" }), msg("p2", to, { text: "segue o documento", fromMe: true, timestamp: new Date(old.getTime() + 60_000) })]);
    await settle();
    const csv = `Número,Nome,Data,Direção,Mensagem\n${to},Contato,10-03-2026 15:00:02,recebida,Bom dia\n${to},Contato,10-03-2026 15:01:00,enviada,segue o documento\n${to},Contato,11-03-2026 09:00:00,recebida,Bom dia`;
    expect((await importHistoryCsv(A.ctx, { accountId, csv, dryRun: true })).messages).toEqual({ new: 1, existing: 2 });
    await importHistoryCsv(A.ctx, { accountId, csv, dryRun: false });
    expect(await rows(to)).toHaveLength(3);
  });

  it("pedido de mensagens antigas: diz se chegaram, se não há mais ou se o celular não respondeu", async () => {
    const to = chat();
    fakeQr.emit(accountId, { type: "message", msg: msg("atual", to, { timestamp: new Date() }) });
    await settle();
    const conversationId = (await rows(to))[0]!.conversationId;
    let requests = 0;
    session().fetchOlder = async () => `REQ${++requests}`;
    const ask = () => requestOlderFromPhone(A.ctx, conversationId);
    const status = () => olderRequestStatus(A.ctx, conversationId);

    await ask();
    expect(await status()).toEqual({ state: "waiting", count: 0 });
    emit([], { requestId: "REQ1" });
    await settle();
    expect(await status()).toEqual({ state: "nothing", count: 0 });

    await ask();
    emit([msg("antiga1", to), msg("antiga2", to)], { requestId: "REQ2" });
    await settle();
    expect(await status()).toEqual({ state: "received", count: 2 });

    process.env.WHATSAPP_QR_OLDER_TIMEOUT_MS = "50";
    await ask();
    await new Promise((r) => setTimeout(r, 80));
    expect((await status()).state).toBe("no_response");
  });
});
