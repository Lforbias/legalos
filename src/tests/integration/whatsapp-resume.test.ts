/** Religar as sessões por QR-Code depois de o servidor reiniciar, e a nova tentativa quando conectar falha. Driver falso. */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { db } from "@/lib/db/client";
import { totpCode, totpStep } from "@/lib/security/totp";
import { setQrDriver } from "@/lib/whatsapp/qr";
import { fakeDriver, fakeQr } from "@/lib/whatsapp/qr/fake-driver";
import { liveSessions } from "@/lib/whatsapp/qr/live";
import { confirmEnrollment, startEnrollment } from "@/server/services/mfa.service";
import { connectQr, resumeQrSessions, startQrSession, stopQrSession } from "@/server/services/whatsapp-qr.service";
import { makeOrgWithOwner, META } from "./helpers";

const saved = { ...process.env };

describe("WhatsApp por QR: religar após reinício", () => {
  let accountId: string;
  let orgId: string;
  const account = () => db.whatsappAccount.findUniqueOrThrow({ where: { id: accountId } });
  const connected = () => vi.waitFor(async () => expect((await account()).qrState).toBe("CONNECTED"), { timeout: 5000 });
  /** O processo morre: some a memória, ficam o banco e as chaves. Sem desconexão educada. */
  const crash = () => {
    for (const [id, live] of liveSessions) {
      live.stopped = true;
      if (live.timer) clearTimeout(live.timer);
      if (live.syncTimer) clearInterval(live.syncTimer);
      live.session?.close();
      liveSessions.delete(id);
    }
  };

  beforeAll(async () => {
    process.env.MFA_ENCRYPTION_KEY = Buffer.alloc(32, 9).toString("base64");
    process.env.CERT_ENCRYPTION_KEY = Buffer.alloc(32, 7).toString("base64");
    setQrDriver(fakeDriver);
    fakeQr.reset();
    // Outros arquivos podem ter deixado números pareados: aqui só conta o deste.
    await db.whatsappQrAuth.deleteMany({});
    const A = await makeOrgWithOwner("resume");
    orgId = A.org.id;
    const s = await startEnrollment(A.owner.id, A.owner.email);
    await confirmEnrollment(A.owner.id, totpCode(s.secret, totpStep()), META);
    fakeQr.state.autoOpen = true;
    process.env.WHATSAPP_QR_FAKE_SCAN_MS = "20";
    accountId = (await connectQr(A.ctx, { label: "Atendimento", riskAck: true })).id;
    await connected();
    fakeQr.state.autoOpen = false;
  });
  afterAll(async () => {
    await stopQrSession(accountId, { logout: true });
    await db.whatsappAccount.deleteMany({ where: { organizationId: orgId } });
    setQrDriver(null);
    process.env = { ...saved };
  });

  it("número já pareado volta a conectar sozinho, sem pedir QR novo", async () => {
    crash();
    await db.whatsappAccount.update({ where: { id: accountId }, data: { qrState: "DISCONNECTED" } });
    const before = fakeQr.state.sessions;
    expect(await resumeQrSessions()).toBe(1);
    await connected();
    expect(fakeQr.state.sessions).toBe(before + 1);
    expect(await account()).toMatchObject({ qrCode: null, downSince: null });
  });

  it("número desligado pela equipe não é religado", async () => {
    crash();
    await db.whatsappAccount.update({ where: { id: accountId }, data: { enabled: false } });
    expect(await resumeQrSessions()).toBe(0);
    expect(liveSessions.has(accountId)).toBe(false);
    await db.whatsappAccount.update({ where: { id: accountId }, data: { enabled: true } });
  });

  it("falha ao conectar: registra a tentativa e tenta de novo sozinho", async () => {
    crash();
    let calls = 0;
    setQrDriver({ connect: (o) => (++calls === 1 ? Promise.reject(new Error("rede fora")) : fakeDriver.connect(o)) });
    await startQrSession(accountId);
    expect(await account()).toMatchObject({ qrState: "CONNECTING", lastMessage: "Reconectando (falha ao conectar), tentativa 1…" });
    expect((await account()).downSince).not.toBeNull();
    await connected();
    expect(calls).toBe(2);
    setQrDriver(fakeDriver);
  });
});
