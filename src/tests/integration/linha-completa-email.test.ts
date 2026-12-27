import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { db } from "@/lib/db/client";
import { NotFoundError, ValidationError } from "@/lib/permissions/check";
import { createCase } from "@/server/services/case.service";
import { consolidatedHistory } from "@/server/services/case-extras.service";
import { clientTimeline } from "@/server/services/client-timeline.service";
import { clientIdForAddress, emailLink, markEmailCase, setEmailLink } from "@/server/services/email-links.service";
import { addMember, makeOrgWithOwner } from "./helpers";

const base = { number: "", legacyNumber: "", title: "Caso", area: "", court: "", courtUnit: "", courtState: "", subject: "", claimValue: "", status: "ACTIVE" as const, phase: "", distributedAt: "", confidential: false, notes: "", responsibleId: "", clientId: "", clientRole: "PLAINTIFF" as const };

describe("linha completa — e-mail ligado ao cliente e ao processo", () => {
  let A: Awaited<ReturnType<typeof makeOrgWithOwner>>;
  let B: Awaited<ReturnType<typeof makeOrgWithOwner>>;
  let lawyer: Awaited<ReturnType<typeof addMember>>;
  let client: string;
  let first: string;
  let thread: string;
  const account = randomUUID();

  beforeAll(async () => {
    A = await makeOrgWithOwner("le-a");
    B = await makeOrgWithOwner("le-b");
    lawyer = await addMember(A.org.id, "LAWYER", "le-adv");
    client = (await db.client.create({ data: { organizationId: A.org.id, type: "PERSON", name: "Cliente E-mail", email: "cliente@exemplo.test" } })).id;
    first = (await createCase(A.ctx, { ...base, title: "Primeiro", clientId: client })).id;
    await db.$executeRaw`INSERT INTO chat_email_accounts(id,organization_id,address,config_enc) VALUES(${account}::uuid,${A.org.id}::uuid,'escritorio@exemplo.test','x')`;
    thread = randomUUID();
    await db.$executeRaw`INSERT INTO chat_email_conversations(id,organization_id,account_id,contact_email,subject,client_id) VALUES(${thread}::uuid,${A.org.id}::uuid,${account}::uuid,'cliente@exemplo.test','Documentos',${client}::uuid)`;
    for (const [direction, status] of [["IN", "RECEIVED"], ["OUT", "SENT"], ["OUT", "UNKNOWN"]] as const)
      await db.$executeRaw`INSERT INTO chat_email_messages(id,organization_id,conversation_id,account_id,provider_id,direction,body,status) VALUES(${randomUUID()}::uuid,${A.org.id}::uuid,${thread}::uuid,${account}::uuid,${randomUUID()},${direction},'oi',${status})`;
  });

  // banco compartilhado: a caixa de mentira não pode sobrar para os outros testes
  afterAll(async () => {
    await db.$executeRaw`DELETE FROM chat_email_accounts WHERE id=${account}::uuid`;
  });

  const mail = async (caseId: string) => (await consolidatedHistory(A.ctx, caseId, 200, { complete: true })).filter((i) => i.source === "E-mail");

  it("reconhece o endereço só quando é de um único cliente", async () => {
    expect(await clientIdForAddress(A.org.id, "cliente@exemplo.TEST")).toBe(client);
    expect(await clientIdForAddress(B.org.id, "cliente@exemplo.test")).toBeNull();
    const other = await db.client.create({ data: { organizationId: A.org.id, type: "PERSON", name: "Outro", email: "dois@exemplo.test" } });
    await db.clientContact.create({ data: { organizationId: A.org.id, clientId: client, name: "Contato", email: "dois@exemplo.test" } });
    expect(await clientIdForAddress(A.org.id, "dois@exemplo.test")).toBeNull();
    await db.client.update({ where: { id: other.id }, data: { deletedAt: new Date() } });
    expect(await clientIdForAddress(A.org.id, "dois@exemplo.test")).toBe(client);
  });

  it("um processo: entra sozinho; dois: espera a marcação", async () => {
    expect((await mail(first)).map((i) => i.detail)).toEqual(["2 e-mails, 1 recebido(s), com cliente@exemplo.test"]);
    const second = (await createCase(A.ctx, { ...base, title: "Segundo", clientId: client })).id;
    expect(await mail(first)).toEqual([]);
    const before = await clientTimeline(A.ctx, client);
    expect(before.pending).toBe(1);
    expect(before.items.filter((i) => i.source === "E-mail")).toHaveLength(1);
    await markEmailCase(A.ctx, thread, second);
    expect(await mail(second)).toHaveLength(1);
    expect(await mail(first)).toEqual([]);
    expect((await clientTimeline(A.ctx, client)).pending).toBe(0);
    await markEmailCase(A.ctx, thread, null);
    expect(await mail(second)).toEqual([]);
  });

  it("isola escritórios, recusa processo de outro cliente e respeita o sigilo", async () => {
    const foreign = (await createCase(A.ctx, { ...base, title: "De outro" })).id;
    await expect(setEmailLink(A.ctx, thread, { clientId: client, caseId: foreign })).rejects.toBeInstanceOf(ValidationError);
    await expect(emailLink(B.ctx, thread)).rejects.toBeInstanceOf(NotFoundError);
    await expect(setEmailLink(B.ctx, thread, { clientId: null, caseId: null })).rejects.toBeInstanceOf(NotFoundError);
    const secret = (await createCase(A.ctx, { ...base, title: "Sigiloso", confidential: true, clientId: client })).id;
    await setEmailLink(A.ctx, thread, { clientId: client, caseId: secret });
    expect((await clientTimeline(lawyer.ctx, client)).items.some((i) => i.source === "E-mail")).toBe(false);
    expect(await emailLink(lawyer.ctx, thread)).toMatchObject({ hidden: true, caseId: null });
    await expect(setEmailLink(lawyer.ctx, thread, { clientId: null, caseId: null })).rejects.toBeInstanceOf(NotFoundError);
  });
});
