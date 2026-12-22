import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { db } from "@/lib/db/client";
import { rotateKeys } from "@/lib/security/rotate-keys";
import { decryptSecret } from "@/lib/security/totp";
import { ForbiddenError, NotFoundError, ConflictError } from "@/lib/permissions/check";
import type { ClientInput } from "@/modules/clients/schemas";
import { createClient } from "@/server/services/client.service";
import { acceptInvitation } from "@/server/services/invitation.service";
import { inviteClientToPortal, listPortalAccess, purgeExpiredPortalInviteSecrets, revealPortalInviteLink, revokePortalInvitation } from "@/server/services/portal.service";
import { META, addMember, makeOrgWithOwner, makeUser } from "./helpers";

const person = (name: string): ClientInput => ({
  type: "PERSON", status: "ACTIVE", name, tradeName: "", document: "", email: "", phone: "", birthDate: "", tags: "", notes: "", addressZip: "", addressStreet: "", addressNumber: "", addressComplement: "", addressDistrict: "", addressCity: "", addressState: "",
});
const KEY = Buffer.alloc(32, 7);
const tokenOf = (link: string) => new URL(link).searchParams.get("token")!;

describe("portal do cliente — link de convite guardado", () => {
  let A: Awaited<ReturnType<typeof makeOrgWithOwner>>;
  let B: Awaited<ReturnType<typeof makeOrgWithOwner>>;
  let clientId: string;
  const previous = process.env.MFA_ENCRYPTION_KEY;
  const row = (email: string) => db.invitation.findFirstOrThrow({ where: { organizationId: A.org.id, email }, orderBy: { createdAt: "desc" } });

  beforeAll(async () => {
    process.env.MFA_ENCRYPTION_KEY = KEY.toString("base64");
    A = await makeOrgWithOwner("link-a");
    B = await makeOrgWithOwner("link-b");
    clientId = (await createClient(A.ctx, person("Cliente do Link"))).id;
  });
  afterAll(async () => {
    await db.invitation.updateMany({ data: { tokenEnc: null } });
    if (previous === undefined) delete process.env.MFA_ENCRYPTION_KEY;
    else process.env.MFA_ENCRYPTION_KEY = previous;
  });

  it("guarda cifrado, mostra só pela ação (auditada) e nunca na listagem nem na auditoria", async () => {
    const sent = await inviteClientToPortal(A.ctx, clientId, "a@example.test");
    const token = tokenOf(sent.link);
    const inv = await row("a@example.test");
    expect(inv.tokenEnc).not.toContain(token);
    expect(decryptSecret(inv.tokenEnc!, KEY)).toBe(token);

    const listed = await listPortalAccess(A.ctx, clientId);
    expect(listed.invitations.find((i) => i.id === inv.id)).toMatchObject({ hasLink: true });
    expect(JSON.stringify(listed)).not.toContain(token);
    expect(JSON.stringify(listed)).not.toContain(inv.tokenEnc);

    expect(await revealPortalInviteLink(A.ctx, inv.id)).toEqual({ link: sent.link });
    const logs = await db.auditLog.findMany({ where: { organizationId: A.org.id } });
    expect(logs.some((l) => l.action === "portal.invite_link_view")).toBe(true);
    expect(JSON.stringify(logs)).not.toContain(token);
  });

  it("exige clients:write + members:invite e respeita o escritório", async () => {
    const inv = await row("a@example.test");
    for (const role of ["LAWYER", "FINANCE"]) {
      const m = await addMember(A.org.id, role, role.toLowerCase());
      await expect(revealPortalInviteLink(m.ctx, inv.id)).rejects.toBeInstanceOf(ForbiddenError);
    }
    await expect(revealPortalInviteLink(B.ctx, inv.id)).rejects.toBeInstanceOf(NotFoundError);
  });

  it("link revelado: o aceite entra no portal mas não marca o e-mail como confirmado; a cópia é apagada", async () => {
    const user = await makeUser("revelado");
    const sent = await inviteClientToPortal(A.ctx, clientId, user.email);
    // como se o e-mail tivesse sido entregue: só a ação revela
    const inv = await row(user.email);
    await db.invitation.update({ where: { id: inv.id }, data: { linkRevealedAt: null } });
    await revealPortalInviteLink(A.ctx, inv.id);
    await acceptInvitation(user.id, tokenOf(sent.link), META);
    expect((await db.user.findUniqueOrThrow({ where: { id: user.id } })).emailVerifiedAt).toBeNull();
    expect(await db.portalAccount.count({ where: { userId: user.id, clientId, revokedAt: null } })).toBe(1);
    expect((await row(user.email)).tokenEnc).toBeNull();
    await expect(revealPortalInviteLink(A.ctx, inv.id)).rejects.toBeInstanceOf(NotFoundError);
  });

  it("link nunca revelado (entregue por e-mail): o aceite continua confirmando o e-mail", async () => {
    const user = await makeUser("por-email");
    const sent = await inviteClientToPortal(A.ctx, clientId, user.email);
    await db.invitation.update({ where: { id: (await row(user.email)).id }, data: { linkRevealedAt: null } });
    await acceptInvitation(user.id, tokenOf(sent.link), META);
    expect((await db.user.findUniqueOrThrow({ where: { id: user.id } })).emailVerifiedAt).not.toBeNull();
  });

  it("sem entrega de e-mail o link aparece na tela e já conta como revelado", async () => {
    const r = await inviteClientToPortal(A.ctx, clientId, "tela@example.test");
    expect(r.emailDelivered).toBe(false);
    expect((await row("tela@example.test")).linkRevealedAt).not.toBeNull();
  });

  it("revogado ou expirado: a cópia some e não há o que mostrar", async () => {
    await inviteClientToPortal(A.ctx, clientId, "rev@example.test");
    const rev = await row("rev@example.test");
    await revokePortalInvitation(A.ctx, rev.id);
    expect((await row("rev@example.test")).tokenEnc).toBeNull();

    await inviteClientToPortal(A.ctx, clientId, "exp@example.test");
    const exp = await row("exp@example.test");
    await db.invitation.update({ where: { id: exp.id }, data: { expiresAt: new Date(Date.now() - 1000) } });
    await expect(revealPortalInviteLink(A.ctx, exp.id)).rejects.toBeInstanceOf(NotFoundError);
    expect(await purgeExpiredPortalInviteSecrets(A.org.id)).toBe(1);
    expect((await row("exp@example.test")).tokenEnc).toBeNull();
  });

  it("troca da chave MFA regrava o link guardado", async () => {
    const next = Buffer.alloc(32, 8);
    // limpa segredos de outros testes, cifrados com outras chaves
    await db.userMfa.deleteMany({});
    await db.webhookEndpoint.deleteMany({});
    await db.organization.updateMany({ data: { datajudApiKeyEnc: null } });
    const inv = await row("a@example.test");
    await rotateKeys(db, { mfa: { old: KEY, next } }, { apply: true });
    expect(decryptSecret((await row("a@example.test")).tokenEnc!, next)).toBe(decryptSecret(inv.tokenEnc!, KEY));
  });

  it("sem chave de cifra o convite funciona como antes, sem guardar o link", async () => {
    delete process.env.MFA_ENCRYPTION_KEY;
    const r = await inviteClientToPortal(A.ctx, clientId, "semchave@example.test");
    expect(r.link).toContain("accept-invite");
    expect(r.stored).toBe(false);
    const inv = await row("semchave@example.test");
    expect(inv.tokenEnc).toBeNull();
    await expect(revealPortalInviteLink(A.ctx, inv.id)).rejects.toBeInstanceOf(ConflictError);
  });
});
