import { describe, expect, it } from "vitest";
import { ForbiddenError, NotFoundError } from "@/lib/permissions/check";
import { createCase } from "@/server/services/case.service";
import { db } from "@/lib/db/client";
import { listClientDocumentsToSend } from "@/server/services/client-documents-send.service";
import { uploadDocument } from "@/server/services/document.service";
import { addMember, makeOrgWithOwner } from "./helpers";

const base = { number: "", legacyNumber: "", title: "Caso", area: "", court: "", courtUnit: "", courtState: "", subject: "", claimValue: "", status: "ACTIVE" as const, phase: "", distributedAt: "", confidential: false, notes: "", responsibleId: "", clientId: "", clientRole: "PLAINTIFF" as const };
const file = (name: string) => ({ name, buffer: Buffer.from("texto de teste") });

describe("documentos que podem ser enviados ao cliente", () => {
  it("junta ficha e processos, sem sigiloso de quem não participa, outro cliente ou outro escritório", async () => {
    const a = await makeOrgWithOwner("env-a");
    const b = await makeOrgWithOwner("env-b");
    const lawyer = await addMember(a.org.id, "LAWYER", "env-adv");
    const client = async (name: string) => (await db.client.create({ data: { organizationId: a.org.id, type: "PERSON", name } })).id;
    const mine = await client("Do envio");
    const other = await client("Outro");
    const open = await createCase(a.ctx, { ...base, title: "Aberto", clientId: mine });
    const secret = await createCase(a.ctx, { ...base, title: "Sigiloso", clientId: mine, confidential: true });
    await uploadDocument(a.ctx, { clientId: mine }, file("ficha.txt"));
    await uploadDocument(a.ctx, { caseId: open.id }, file("processo.txt"));
    await uploadDocument(a.ctx, { caseId: secret.id }, file("segredo.txt"));
    await uploadDocument(a.ctx, { clientId: other }, file("alheio.txt"));

    // processo de outro cliente em que este aparece só como outra parte (sem vínculo de ficha): nada dele é enviado
    const adverse = await createCase(a.ctx, { ...base, title: "Contra", clientId: other });
    await db.caseParty.create({ data: { caseId: adverse.id, organizationId: a.org.id, role: "DEFENDANT", name: "Do envio", isOurClient: false } });
    await uploadDocument(a.ctx, { caseId: adverse.id }, file("adverso.txt"));

    const names = async (ctx: typeof a.ctx) => (await listClientDocumentsToSend(ctx, mine)).map((d) => d.name).sort();
    expect(await names(a.ctx)).toEqual(["ficha.txt", "processo.txt", "segredo.txt"]);
    expect(await names(lawyer.ctx)).toEqual(["ficha.txt", "processo.txt"]);
    await expect(listClientDocumentsToSend(b.ctx, mine)).rejects.toThrow(NotFoundError);
    await expect(listClientDocumentsToSend({ ...a.ctx, isOwner: false, permissions: new Set() }, mine)).rejects.toThrow(ForbiddenError);
  });
});
