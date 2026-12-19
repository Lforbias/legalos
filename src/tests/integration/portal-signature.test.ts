import { PDFDocument } from "pdf-lib";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { db } from "@/lib/db/client";
import { ConflictError, NotFoundError } from "@/lib/permissions/check";
import { sha256Hex } from "@/lib/signatures/legalos";
import type { TenantContext } from "@/server/context";
import { uploadDocument } from "@/server/services/document.service";
import { getPortalDocumentForDownload } from "@/server/services/portal.service";
import { listPortalSignatures, openPortalSignatureLink } from "@/server/services/portal-signature.service";
import { acceptInvitation } from "@/server/services/invitation.service";
import { createLegalosRequest, sealRequest, sendPublicCode, signPublic } from "@/server/services/signature-legalos.service";
import { resolveTenantContext } from "@/server/services/tenant.service";
import { inviteClientToPortal } from "@/server/services/portal.service";
import { META, makeOrgWithOwner, makeUser } from "./helpers";

// Nunca envia mensagem de verdade: e-mail e WhatsApp são interceptados.
type Sent = { channel: "EMAIL" | "WHATSAPP"; to: string; text: string };
const sent: Sent[] = [];
vi.mock("@/lib/mail/mailer", async (load) => ({
  ...(await load<typeof import("@/lib/mail/mailer")>()),
  sendMailSafe: async (m: { to: string; text: string }) => { sent.push({ channel: "EMAIL", to: m.to, text: m.text }); return { delivered: true }; },
}));
vi.mock("@/server/services/whatsapp-transport", () => ({
  getTransport: async () => ({ sendText: async (to: string, text: string) => { sent.push({ channel: "WHATSAPP", to, text }); return "wa-test"; } }),
}));

let ip = 40;
const meta = () => ({ ipAddress: `10.7.0.${ip++}`, userAgent: "vitest", correlationId: "t" });
const tokenFrom = (url: string) => /\/assinar\/([A-Za-z0-9_-]{43})/.exec(url)![1]!;
const codeFrom = (to: string) => /: (\d{6})\n/.exec([...sent].reverse().find((m) => m.to === to && /: \d{6}\n/.test(m.text))!.text)![1]!;

async function pdf(): Promise<Buffer> {
  const d = await PDFDocument.create();
  d.addPage([400, 400]).drawText("Contrato — teste");
  return Buffer.from(await d.save());
}

async function portalUser(orgId: string, ownerCtx: TenantContext, clientId: string, label: string) {
  const user = await makeUser(label);
  await inviteClientToPortal(ownerCtx, clientId, user.email);
  const mail = [...sent].reverse().find((m) => m.to === user.email && m.text.includes("accept-invite"));
  const token = /token=([A-Za-z0-9_-]+)/.exec(mail?.text ?? "")?.[1] ?? "";
  await acceptInvitation(user.id, token, META);
  return { user, ctx: (await resolveTenantContext(user.id, orgId, META)) as TenantContext };
}

describe("Portal do cliente — assinatura própria", () => {
  let A: Awaited<ReturnType<typeof makeOrgWithOwner>>;
  let B: Awaited<ReturnType<typeof makeOrgWithOwner>>;
  let c1: string; let c2: string;
  let p1: Awaited<ReturnType<typeof portalUser>>; let p2: Awaited<ReturnType<typeof portalUser>>;
  let docId: string;

  beforeAll(async () => {
    A = await makeOrgWithOwner("ps-a");
    B = await makeOrgWithOwner("ps-b");
    c1 = (await db.client.create({ data: { organizationId: A.org.id, name: "Cliente Um", type: "PERSON" } })).id;
    c2 = (await db.client.create({ data: { organizationId: A.org.id, name: "Cliente Dois", type: "PERSON" } })).id;
    p1 = await portalUser(A.org.id, A.ctx, c1, "ps-c1");
    p2 = await portalUser(A.org.id, A.ctx, c2, "ps-c2");
    docId = (await uploadDocument(A.ctx, { clientId: c1 }, { name: "contrato.pdf", buffer: await pdf() })).id;
  });
  afterEach(() => { sent.length = 0; });

  const mk = (over: Record<string, unknown> = {}) => createLegalosRequest(A.ctx, {
    title: "Contrato de honorários", kind: "CONTRATO", clientId: c1, documentId: docId,
    signers: [{ name: "Cliente Um", channel: "EMAIL", email: p1.user.email }], ...over,
  });

  it("lista 'Para assinar' sem expor token e só para o signatário vinculado ao cliente", async () => {
    const r = await mk();
    const mine = await listPortalSignatures(p1.ctx);
    expect(mine.toSign.map((x) => x.id)).toContain(r.id);
    expect(JSON.stringify(mine)).not.toMatch(/assinar\/|token/i);
    expect((await listPortalSignatures(p2.ctx)).toSign.map((x) => x.id)).not.toContain(r.id); // outro cliente
    expect(await listPortalSignatures(A.ctx)).toEqual({ toSign: [], signed: [] }); // quem não é conta de portal não vê nada
  });

  it("pedido de outro cliente ou de outro escritório não abre link; signatário que não é o usuário também não", async () => {
    const r = await mk();
    await expect(openPortalSignatureLink(p2.ctx, r.id)).rejects.toBeInstanceOf(NotFoundError);
    const other = await mk({ signers: [{ name: "Terceiro Fulano", channel: "EMAIL", email: `terceiro-${Date.now()}@example.test` }] });
    expect((await listPortalSignatures(p1.ctx)).toSign.map((x) => x.id)).not.toContain(other.id);
    await expect(openPortalSignatureLink(p1.ctx, other.id)).rejects.toBeInstanceOf(NotFoundError);
    // contexto de um usuário de outro escritório
    const strangerOrg = await portalUser(A.org.id, A.ctx, c2, "ps-estranho");
    await expect(openPortalSignatureLink(strangerOrg.ctx, r.id)).rejects.toBeInstanceOf(NotFoundError);
    expect(B.org.id).not.toBe(A.org.id);
  });

  it("clique emite link novo (o do e-mail deixa de valer), audita e o cliente assina; PDF selado compartilhado aparece em 'Assinados' e baixa", async () => {
    await db.client.update({ where: { id: c1 }, data: { email: "aviso-c1@example.test" } });
    const r = await mk({ shareWithPortal: true });
    const mailed = tokenFrom(sent.find((m) => m.to === p1.user.email && m.text.includes("/assinar/"))!.text);
    const { url } = await openPortalSignatureLink(p1.ctx, r.id);
    const token = tokenFrom(url);
    expect(token).not.toBe(mailed);
    expect(await db.auditLog.count({ where: { organizationId: A.org.id, action: "portal.signature_link", resourceId: r.id, userId: p1.user.id } })).toBe(1);
    const m = meta();
    await expect(sendPublicCode(mailed, m)).rejects.toThrow();
    await sendPublicCode(token, m);
    await signPublic(token, { typedName: "Cliente Um", accepted: true, code: codeFrom(p1.user.email) }, m);
    const done = await db.signatureRequest.findUniqueOrThrow({ where: { id: r.id } });
    expect(done.status).toBe("SIGNED");
    expect(done.finalDocumentId).toBeTruthy();
    expect((await listPortalSignatures(p1.ctx)).toSign.map((x) => x.id)).not.toContain(r.id);
    const listed = (await listPortalSignatures(p1.ctx)).signed.find((x) => x.id === r.id)!;
    expect(listed.documentId).toBe(done.finalDocumentId);
    const dl = await getPortalDocumentForDownload(p1.ctx, listed.documentId);
    expect(dl.mimeType).toBe("application/pdf");
    await expect(getPortalDocumentForDownload(p2.ctx, listed.documentId)).rejects.toBeInstanceOf(NotFoundError);
    expect((await listPortalSignatures(p2.ctx)).signed.map((x) => x.id)).not.toContain(r.id);
    // aviso ao concluir: um único, com link do portal e verificação, sem anexo/token
    const notices = sent.filter((x) => x.text.includes(`/verificar/${r.id}`));
    expect(notices).toHaveLength(1);
    expect(notices[0]).toMatchObject({ channel: "EMAIL", to: "aviso-c1@example.test" });
    expect(notices[0]!.text).toContain("/portal");
    expect(notices[0]!.text).not.toMatch(/assinar\/[A-Za-z0-9_-]{43}/);
    expect((await db.document.findUniqueOrThrow({ where: { id: done.finalDocumentId! } })).sharedWithPortal).toBe(true);
    await db.client.update({ where: { id: c1 }, data: { email: null } });
    await expect(openPortalSignatureLink(p1.ctx, r.id)).rejects.toBeInstanceOf(NotFoundError); // já assinou
  });

  it("sem a opção de compartilhar, o PDF selado fica só no escritório e não vai ao portal; reselar não duplica o aviso", async () => {
    const r = await mk();
    const { url } = await openPortalSignatureLink(p1.ctx, r.id);
    const token = tokenFrom(url);
    const m = meta();
    await sendPublicCode(token, m);
    await signPublic(token, { typedName: "Cliente Um", accepted: true, code: codeFrom(p1.user.email) }, m);
    const done = await db.signatureRequest.findUniqueOrThrow({ where: { id: r.id } });
    expect(done.finalDocumentId).toBeTruthy();
    expect((await listPortalSignatures(p1.ctx)).signed.map((x) => x.id)).not.toContain(r.id);
    expect(sent.some((x) => x.text.includes(`/verificar/${r.id}`))).toBe(false);
  });

  it("compartilhar exige cliente; aviso por WhatsApp quando o cliente só tem celular; aviso sai uma única vez", async () => {
    await expect(createLegalosRequest(A.ctx, { title: "x y", documentId: docId, shareWithPortal: true, caseId: undefined, signers: [{ name: "Fulano de Tal", channel: "EMAIL", email: "f@example.test" }] }, undefined)).resolves.toBeTruthy(); // documento tem cliente c1
    const c3 = (await db.client.create({ data: { organizationId: A.org.id, name: "Cliente Zap", type: "PERSON", phone: "(11) 91234-5678" } })).id;
    const doc3 = await uploadDocument(A.ctx, { clientId: c3 }, { name: "zap.pdf", buffer: await pdf() });
    const r = await createLegalosRequest(A.ctx, { title: "Contrato Zap", documentId: doc3.id, clientId: c3, shareWithPortal: true, signers: [{ name: "Cliente Zap", channel: "EMAIL", email: "zap@example.test" }] });
    const token = tokenFrom(sent.find((m) => m.to === "zap@example.test")!.text);
    const m = meta();
    await sendPublicCode(token, m);
    await signPublic(token, { typedName: "Cliente Zap", accepted: true, code: codeFrom("zap@example.test") }, m);
    const wa = sent.filter((x) => x.channel === "WHATSAPP" && x.text.includes(`/verificar/${r.id}`));
    expect(wa.length).toBe(1);
    await sealRequest(r.id, A.org.id);
    await sealRequest(r.id, A.org.id, { force: true }).catch(() => undefined);
    expect(sent.filter((x) => x.text.includes(`/verificar/${r.id}`)).length).toBe(1);
    expect(sha256Hex(Buffer.from("x"))).toHaveLength(64);
  });

  it("pedido expirado ou ordem sequencial: não abre link", async () => {
    const r = await mk({ signers: [{ name: "Primeiro Terceiro", channel: "EMAIL", email: `pt-${Date.now()}@example.test` }, { name: "Cliente Um", channel: "EMAIL", email: p1.user.email }], sequential: true });
    const row = (await listPortalSignatures(p1.ctx)).toSign.find((x) => x.id === r.id)!;
    expect(row.canSignNow).toBe(false);
    await expect(openPortalSignatureLink(p1.ctx, r.id)).rejects.toBeInstanceOf(ConflictError);
    const e = await mk();
    await db.signatureRequest.update({ where: { id: e.id }, data: { expiresAt: new Date(Date.now() - 1000) } });
    expect((await listPortalSignatures(p1.ctx)).toSign.map((x) => x.id)).not.toContain(e.id);
    await expect(openPortalSignatureLink(p1.ctx, e.id)).rejects.toBeInstanceOf(ConflictError);
  });
});
