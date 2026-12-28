/** Ligações de saída pelo WhatsApp (`whatsapp-call.service`), com a ligação inteira simulada. */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { db } from "@/lib/db/client";
import { totpCode, totpStep } from "@/lib/security/totp";
import { ForbiddenError } from "@/lib/permissions/check";
import { setQrDriver } from "@/lib/whatsapp/qr";
import { fakeDriver, fakeQr } from "@/lib/whatsapp/qr/fake-driver";
import { liveSessions } from "@/lib/whatsapp/qr/live";
import type { CallHandle } from "@/lib/whatsapp/qr/types";
import { confirmEnrollment, startEnrollment } from "@/server/services/mfa.service";
import { setChatBlocked } from "@/server/services/chat-workbench.service";
import { callConversation, continueCall } from "@/server/services/whatsapp-call.service";
import { connectQr, stopQrSession } from "@/server/services/whatsapp-qr.service";
import { addMember, makeOrgWithOwner, META } from "./helpers";

const saved = { ...process.env };
const AUDIO = Buffer.alloc(3200).toString("base64");

describe("ligação pelo WhatsApp", () => {
  type Org = Awaited<ReturnType<typeof makeOrgWithOwner>> & { accountId: string };
  const orgs: Org[] = [];
  let n = 0;

  /** Cada cenário usa um escritório novo: o teto de 8 ligações por hora é por escritório. */
  async function office() {
    const A = await makeOrgWithOwner("ligacao");
    const s = await startEnrollment(A.owner.id, A.owner.email);
    await confirmEnrollment(A.owner.id, totpCode(s.secret, totpStep()), META);
    const accountId = (await connectQr(A.ctx, { label: "Atendimento", riskAck: true })).id;
    const o = { ...A, accountId };
    orgs.push(o);
    return o;
  }
  async function conversation(o: Org) {
    const waId = `55719${String(80000000 + ++n)}`;
    fakeQr.emit(o.accountId, { type: "message", msg: { id: `L${n}`, chat: waId, fromMe: false, name: "Contato", text: "oi", timestamp: new Date(), media: null } });
    await liveSessions.get(o.accountId)!.events;
    const c = await db.whatsappConversation.findFirstOrThrow({ where: { accountId: o.accountId, waId } });
    return { id: c.id, waId };
  }
  const handle = (over: Partial<CallHandle> = {}) => ({ say: vi.fn(async () => undefined), listen: vi.fn(async () => Buffer.from("resposta")), hangup: vi.fn(async () => undefined), ended: vi.fn(() => false), ...over });
  const wire = (o: Org, call: (chat: string) => Promise<CallHandle | null>) => {
    const spy = vi.fn(call);
    liveSessions.get(o.accountId)!.session!.call = spy;
    return spy;
  };
  const audits = (o: Org) => db.auditLog.findMany({ where: { organizationId: o.org.id, action: "whatsapp.call_placed" } });

  beforeAll(() => {
    process.env.MFA_ENCRYPTION_KEY = Buffer.alloc(32, 9).toString("base64");
    process.env.CERT_ENCRYPTION_KEY = Buffer.alloc(32, 7).toString("base64");
    setQrDriver(fakeDriver);
  });
  beforeEach(() => fakeQr.reset());
  afterAll(async () => {
    for (const o of orgs) await stopQrSession(o.accountId, { logout: false });
    await db.whatsappAccount.deleteMany({ where: { organizationId: { in: orgs.map((o) => o.org.id) } } });
    setQrDriver(null);
    process.env = { ...saved };
  });

  it("recado: liga, fala, desliga e registra na auditoria", async () => {
    const o = await office();
    const c = await conversation(o);
    const h = handle();
    const spy = wire(o, async () => h);
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const p = callConversation(o.ctx, c.id, AUDIO);
    await vi.waitFor(() => expect(h.say).toHaveBeenCalled());
    await vi.advanceTimersByTimeAsync(1500);
    const r = await p;
    vi.useRealTimers();
    expect(r).toMatchObject({ atendida: true, encerrada: true });
    expect(spy).toHaveBeenCalledWith(c.waId);
    expect(h.listen).not.toHaveBeenCalled();
    expect(h.hangup).toHaveBeenCalledOnce();
    expect((await audits(o))[0]?.metadata).toMatchObject({ answered: true, conversation: false });
  });

  it("conversa em turnos: devolve a resposta, continua e encerra", async () => {
    const o = await office();
    const c = await conversation(o);
    const h = handle();
    wire(o, async () => h);
    const r = (await callConversation(o.ctx, c.id, AUDIO, true)) as { ligacaoId: string; audio: string; encerrada: boolean };
    expect(r.encerrada).toBe(false);
    expect(Buffer.from(r.audio, "base64").toString()).toBe("resposta");
    await expect(callConversation(o.ctx, c.id, AUDIO)).rejects.toThrow("Já há uma ligação");
    expect(await continueCall(o.ctx, r.ligacaoId, AUDIO, false)).toMatchObject({ encerrada: false });
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const last = continueCall(o.ctx, r.ligacaoId, AUDIO, true);
    await vi.advanceTimersByTimeAsync(1500);
    expect(await last).toMatchObject({ encerrada: true });
    vi.useRealTimers();
    expect(h.say).toHaveBeenCalledTimes(3);
    expect(h.hangup).toHaveBeenCalledOnce();
    await expect(continueCall(o.ctx, r.ligacaoId, AUDIO, false)).rejects.toThrow("já terminou");
  });

  it("só quem ligou continua; fala enquanto a anterior toca é recusada", async () => {
    const o = await office();
    const c = await conversation(o);
    let release!: () => void;
    const h = handle();
    wire(o, async () => h);
    const r = (await callConversation(o.ctx, c.id, AUDIO, true)) as { ligacaoId: string };
    const colleague = await addMember(o.org.id, "ADMIN");
    await expect(continueCall(colleague.ctx, r.ligacaoId, AUDIO, false)).rejects.toThrow("já terminou");
    vi.mocked(h.say).mockImplementationOnce(() => new Promise<void>((res) => (release = () => res())));
    const speaking = continueCall(o.ctx, r.ligacaoId, AUDIO, false);
    await expect(continueCall(o.ctx, r.ligacaoId, AUDIO, false)).rejects.toThrow("ainda está tocando");
    release();
    await speaking;
    vi.mocked(h.ended).mockReturnValue(true);
    expect(await continueCall(o.ctx, r.ligacaoId, AUDIO, false)).toMatchObject({ encerrada: true });
  });

  it("contato desligou ou erro no áudio: encerra e libera a próxima", async () => {
    const o = await office();
    const c = await conversation(o);
    const broken = handle({ say: vi.fn(async () => { throw new Error("áudio falhou"); }) });
    wire(o, async () => broken);
    await expect(callConversation(o.ctx, c.id, AUDIO, true)).rejects.toThrow("áudio falhou");
    expect(broken.hangup).toHaveBeenCalled();
    wire(o, async () => handle());
    expect(await callConversation(o.ctx, c.id, AUDIO, true)).toMatchObject({ atendida: true });
  });

  it("sem ninguém falar por 90 s, desliga sozinha", async () => {
    const o = await office();
    const c = await conversation(o);
    const h = handle();
    wire(o, async () => h);
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const r = (await callConversation(o.ctx, c.id, AUDIO, true)) as { ligacaoId: string };
    await vi.advanceTimersByTimeAsync(90_000);
    vi.useRealTimers();
    expect(h.hangup).toHaveBeenCalled();
    await expect(continueCall(o.ctx, r.ligacaoId, AUDIO, false)).rejects.toThrow("já terminou");
  });

  it("não atendida", async () => {
    const o = await office();
    const c = await conversation(o);
    wire(o, async () => null);
    expect(await callConversation(o.ctx, c.id, AUDIO)).toEqual({ atendida: false, encerrada: true });
    expect((await audits(o))[0]?.metadata).toMatchObject({ answered: false });
  });

  it("recusas: áudio, permissão, outro escritório, bloqueado, desconectado e desligado no servidor", async () => {
    const o = await office();
    const other = await office();
    const c = await conversation(o);
    const spy = wire(o, async () => handle());
    for (const bad of [Buffer.alloc(100), Buffer.alloc(3201), Buffer.alloc(16_000 * 2 * 40 + 2)]) await expect(callConversation(o.ctx, c.id, bad.toString("base64"))).rejects.toThrow("Áudio inválido");
    const reader = await addMember(o.org.id, "CLIENT");
    await expect(callConversation(reader.ctx, c.id, AUDIO)).rejects.toBeInstanceOf(ForbiddenError);
    await expect(callConversation(other.ctx, c.id, AUDIO)).rejects.toThrow("não encontrada");
    await setChatBlocked(o.ctx, c.id, true, "pediu para não ligar");
    await expect(callConversation(o.ctx, c.id, AUDIO)).rejects.toThrow("bloqueado");
    await setChatBlocked(o.ctx, c.id, false, "voltou atrás");
    expect(spy).not.toHaveBeenCalled();
    delete liveSessions.get(o.accountId)!.session!.call;
    await expect(callConversation(o.ctx, c.id, AUDIO)).rejects.toThrow("desligadas neste servidor");
    await stopQrSession(o.accountId, { logout: false });
    await expect(callConversation(o.ctx, c.id, AUDIO)).rejects.toThrow("precisa estar conectado");
  });

  it("no máximo 8 ligações por hora por escritório", async () => {
    const o = await office();
    const c = await conversation(o);
    const spy = wire(o, async () => null);
    for (let i = 0; i < 8; i++) await callConversation(o.ctx, c.id, AUDIO);
    await expect(callConversation(o.ctx, c.id, AUDIO)).rejects.toThrow("Limite de 8");
    expect(spy).toHaveBeenCalledTimes(8);
  });

  it("enquanto uma ligação ainda está chamando, o escritório não começa outra", async () => {
    const o = await office();
    const first = await conversation(o);
    const second = await conversation(o);
    let answer!: (h: CallHandle | null) => void;
    const spy = wire(o, () => new Promise((r) => (answer = r)));
    const ringing = callConversation(o.ctx, first.id, AUDIO);
    await vi.waitFor(() => expect(spy).toHaveBeenCalledOnce());
    const release = answer;
    const attempt = callConversation(o.ctx, second.id, AUDIO).then(() => "aceita", () => "recusada");
    const outcome = await Promise.race([attempt, vi.waitFor(() => expect(spy).toHaveBeenCalledTimes(2)).then(() => "tocou")]);
    release(null);
    if (outcome === "tocou") answer(null);
    await Promise.all([ringing, attempt]);
    expect(outcome).toBe("recusada");
    // A vaga é devolvida quando ninguém atende e também quando a ligação falha.
    wire(o, async () => { throw new Error("sem rede"); });
    await expect(callConversation(o.ctx, second.id, AUDIO)).rejects.toThrow("sem rede");
    wire(o, async () => null);
    expect(await callConversation(o.ctx, second.id, AUDIO)).toMatchObject({ atendida: false });
  });
});
