import { beforeAll, describe, expect, it, vi } from "vitest";
import { db } from "@/lib/db/client";
import { NotFoundError, ValidationError } from "@/lib/permissions/check";
import type { TenantContext } from "@/server/context";
import { acceptInvitation } from "@/server/services/invitation.service";
import { createClientPending, submitMyPendingFiles } from "@/server/services/portal-plus.service";
import { inviteClientToPortal } from "@/server/services/portal.service";
import { resolveTenantContext } from "@/server/services/tenant.service";
import { META, makeOrgWithOwner, makeUser } from "./helpers";

// Nunca envia mensagem de verdade: o convite é interceptado.
const sent: { to: string; text: string }[] = [];
vi.mock("@/lib/mail/mailer", async (load) => ({
  ...(await load<typeof import("@/lib/mail/mailer")>()),
  sendMailSafe: async (m: { to: string; text: string }) => { sent.push(m); return { delivered: true }; },
}));

const pdf = { name: "rg.pdf", buffer: Buffer.from("%PDF-1.4 teste") };

describe("Portal do cliente — enviar arquivo na pendência", () => {
  let A: Awaited<ReturnType<typeof makeOrgWithOwner>>;
  let c1: string;
  let c2: string;
  let p1: TenantContext;
  let p2: TenantContext;

  async function portalUser(clientId: string, label: string) {
    const user = await makeUser(label);
    await inviteClientToPortal(A.ctx, clientId, user.email);
    const mail = [...sent].reverse().find((m) => m.to === user.email && m.text.includes("accept-invite"));
    await acceptInvitation(user.id, /token=([A-Za-z0-9_-]+)/.exec(mail?.text ?? "")?.[1] ?? "", META);
    return (await resolveTenantContext(user.id, A.org.id, META)) as TenantContext;
  }
  const pending = async (clientId: string) => (await createClientPending(A.ctx, { clientId, title: "Enviar o RG" })).id;
  const docs = (clientId: string) => db.document.findMany({ where: { organizationId: A.org.id, clientId } });

  beforeAll(async () => {
    A = await makeOrgWithOwner("pu-a");
    c1 = (await db.client.create({ data: { organizationId: A.org.id, name: "Cliente Um", type: "PERSON" } })).id;
    c2 = (await db.client.create({ data: { organizationId: A.org.id, name: "Cliente Dois", type: "PERSON" } })).id;
    p1 = await portalUser(c1, "pu-c1");
    p2 = await portalUser(c2, "pu-c2");
  });

  it("outro cliente e usuário da equipe não enviam arquivo na pendência", async () => {
    const id = await pending(c1);
    await expect(submitMyPendingFiles(p2, id, [pdf])).rejects.toBeInstanceOf(NotFoundError);
    await expect(submitMyPendingFiles(A.ctx, id, [pdf])).rejects.toThrow();
    expect(await docs(c1)).toHaveLength(0);
  });

  it("recusa tipo não permitido, conteúdo falso, arquivo grande demais e envio vazio, sem gravar nada", async () => {
    const id = await pending(c1);
    for (const files of [
      [],
      [{ name: "pagina.html", buffer: Buffer.from("<script>") }],
      [{ name: "falso.pdf", buffer: Buffer.from("MZ executável") }],
      [pdf, { name: "virus.exe", buffer: Buffer.from("MZ") }],
      [{ name: "grande.pdf", buffer: Buffer.concat([pdf.buffer, Buffer.alloc(8 * 1024 * 1024)]) }],
    ]) await expect(submitMyPendingFiles(p1, id, files)).rejects.toBeInstanceOf(ValidationError);
    expect(await docs(c1)).toHaveLength(0);
    expect((await db.clientPending.findUniqueOrThrow({ where: { id } })).status).toBe("OPEN");
  });

  it("o arquivo entra nos documentos do cliente, sem compartilhar, e a pendência vai para conferência", async () => {
    const id = await pending(c1);
    await submitMyPendingFiles(p1, id, [pdf], "frente e verso");
    const [doc, ...rest] = await docs(c1);
    expect(rest).toHaveLength(0);
    expect(doc).toMatchObject({ name: "rg.pdf", mimeType: "application/pdf", sharedWithPortal: false, caseId: null });
    expect(await db.clientPending.findUniqueOrThrow({ where: { id } })).toMatchObject({ status: "CLIENT_DONE", clientNote: "frente e verso" });
    expect(await docs(c2)).toHaveLength(0);
    await expect(submitMyPendingFiles(p1, id, [pdf])).rejects.toThrow(NotFoundError);
  });
});
