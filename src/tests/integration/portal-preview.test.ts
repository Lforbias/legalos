import { beforeAll, describe, expect, it } from "vitest";
import { db } from "@/lib/db/client";
import { ForbiddenError, NotFoundError } from "@/lib/permissions/check";
import type { ClientInput } from "@/modules/clients/schemas";
import { createClient } from "@/server/services/client.service";
import { listMyMessages, listMyPendings, approvedUpdatesForPortalCase } from "@/server/services/portal-plus.service";
import { canPreviewPortal, previewPortalCase, previewPortalHome } from "@/server/services/portal-preview.service";
import { getPortalCase, listPortalCases, listPortalDocuments } from "@/server/services/portal.service";
import { addMember, makeOrgWithOwner } from "./helpers";

const person = (name: string): ClientInput => ({
  type: "PERSON", status: "ACTIVE", name, tradeName: "", document: "", email: "", phone: "", birthDate: "", tags: "", notes: "", addressZip: "", addressStreet: "", addressNumber: "", addressComplement: "", addressDistrict: "", addressCity: "", addressState: "",
});

describe("portal do cliente — ver como o cliente vê", () => {
  let A: Awaited<ReturnType<typeof makeOrgWithOwner>>;
  let B: Awaited<ReturnType<typeof makeOrgWithOwner>>;
  let lawyer: Awaited<ReturnType<typeof addMember>>;
  let portalUser: Awaited<ReturnType<typeof addMember>>;
  let clientId: string;
  let otherClientId: string;
  let openCase: string;
  let secretCase: string;
  let unsharedCase: string;

  const makeCase = async (title: string, extra: { sharedWithPortal?: boolean; confidential?: boolean }, party = clientId) => {
    const c = await db.case.create({ data: { organizationId: A.org.id, title, ...extra } });
    await db.caseParty.create({ data: { organizationId: A.org.id, caseId: c.id, clientId: party, name: "Cliente", role: "PLAINTIFF", isOurClient: true } });
    return c.id;
  };
  const makeDoc = (name: string, extra: { caseId?: string; clientId?: string; sharedWithPortal?: boolean }) =>
    db.document.create({ data: { organizationId: A.org.id, name, mimeType: "application/pdf", sizeBytes: 10, sha256: "x", storageKey: `${A.org.id}/${name}`, sharedAt: new Date(), ...extra } });

  beforeAll(async () => {
    A = await makeOrgWithOwner("previa-a");
    B = await makeOrgWithOwner("previa-b");
    lawyer = await addMember(A.org.id, "LAWYER", "previa-adv");
    clientId = (await createClient(A.ctx, person("Cliente da Prévia"))).id;
    otherClientId = (await createClient(A.ctx, person("Outro Cliente"))).id;
    openCase = await makeCase("Compartilhado", { sharedWithPortal: true });
    secretCase = await makeCase("Sigiloso", { sharedWithPortal: true, confidential: true });
    unsharedCase = await makeCase("Não compartilhado", {});
    await makeCase("De outro cliente", { sharedWithPortal: true }, otherClientId);
    await makeDoc("visivel.pdf", { caseId: openCase, sharedWithPortal: true });
    await makeDoc("do-cliente.pdf", { clientId, sharedWithPortal: true });
    await makeDoc("sigiloso.pdf", { caseId: secretCase, sharedWithPortal: true });
    await makeDoc("interno.pdf", { caseId: openCase });
    await makeDoc("outro.pdf", { clientId: otherClientId, sharedWithPortal: true });
    await db.portalUpdate.createMany({ data: [
      { organizationId: A.org.id, caseId: openCase, originalText: "segredo original", plainText: "Aprovado", status: "APPROVED", approvedAt: new Date() },
      { organizationId: A.org.id, caseId: openCase, originalText: "o", plainText: "Rascunho" },
    ] });
    await db.clientPending.createMany({ data: [
      { organizationId: A.org.id, clientId, title: "Levar RG" },
      { organizationId: A.org.id, clientId, title: "Laudo do sigiloso", caseId: secretCase },
    ] });
    await db.portalMessage.create({ data: { organizationId: A.org.id, clientId, fromClient: true, body: "Olá" } });
    portalUser = await addMember(A.org.id, "CLIENT", "previa-cli");
    await db.portalAccount.create({ data: { organizationId: A.org.id, clientId, userId: portalUser.user.id } });
  });

  it("mostra o mesmo que o cliente vê", async () => {
    const view = await previewPortalHome(A.ctx, clientId);
    expect(view.cases).toEqual(await listPortalCases(portalUser.ctx));
    expect(view.documents).toEqual(await listPortalDocuments(portalUser.ctx));
    expect(view.pendings).toEqual(await listMyPendings(portalUser.ctx));
    expect(view.messages).toEqual(await listMyMessages(portalUser.ctx));
    expect(view.withheld).toBe(0);
    expect(view.documents.map((d) => d.name).sort()).toEqual(["do-cliente.pdf", "sigiloso.pdf", "visivel.pdf"]);
    const one = await previewPortalCase(A.ctx, clientId, openCase);
    const real = await getPortalCase(portalUser.ctx, openCase);
    expect({ case: one.case, documents: one.documents }).toEqual(real);
    expect(one.updates).toEqual(await approvedUpdatesForPortalCase(portalUser.ctx, openCase));
    expect(JSON.stringify(one)).not.toMatch(/segredo original|Rascunho|interno\.pdf/);
  });

  it("aplica o sigilo a quem olha", async () => {
    const view = await previewPortalHome(lawyer.ctx, clientId);
    expect(view.cases.map((c) => c.title)).toEqual(["Compartilhado"]);
    expect(JSON.stringify(view)).not.toMatch(/Sigiloso|sigiloso/);
    expect(view.withheld).toBe(3);
    await expect(previewPortalCase(lawyer.ctx, clientId, secretCase)).rejects.toBeInstanceOf(NotFoundError);
  });

  it("não marca como lido, não cria acesso nem convite e registra na auditoria", async () => {
    const counts = () => Promise.all([db.portalAccount.count(), db.invitation.count(), db.session.count(), db.portalMessage.count({ where: { readAt: null } })]);
    const before = await counts();
    const since = new Date();
    await previewPortalHome(lawyer.ctx, clientId);
    await previewPortalCase(lawyer.ctx, clientId, openCase);
    expect(await counts()).toEqual(before);
    const rows = await db.auditLog.findMany({ where: { action: "portal.preview", userId: lawyer.user.id, createdAt: { gte: since } }, orderBy: { createdAt: "asc" } });
    expect(rows).toHaveLength(2);
    expect(rows.every((r) => r.resourceId === clientId && r.organizationId === A.org.id)).toBe(true);
    expect(rows.some((r) => (r.metadata as { caseId?: string } | null)?.caseId === openCase)).toBe(true);
  });

  it("recusa quem não tem permissão, outro escritório e processo não compartilhado", async () => {
    const assistant = await addMember(A.org.id, "ASSISTANT", "previa-est");
    expect(canPreviewPortal(assistant.ctx)).toBe(false);
    await expect(previewPortalHome(assistant.ctx, clientId)).rejects.toBeInstanceOf(ForbiddenError);
    await expect(previewPortalHome(portalUser.ctx, clientId)).rejects.toBeInstanceOf(ForbiddenError);
    await expect(previewPortalHome(B.ctx, clientId)).rejects.toBeInstanceOf(NotFoundError);
    await expect(previewPortalCase(A.ctx, clientId, unsharedCase)).rejects.toBeInstanceOf(NotFoundError);
    await expect(previewPortalCase(A.ctx, otherClientId, openCase)).rejects.toBeInstanceOf(NotFoundError);
  });
});
