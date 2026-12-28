import { beforeAll, describe, expect, it } from "vitest";
import { db } from "@/lib/db/client";
import { ConflictError, ForbiddenError, NotFoundError, ValidationError } from "@/lib/permissions/check";
import { roleLabel } from "@/lib/permissions/roles";
import { addDays, todayYmd } from "@/lib/dates/ymd";
import { createCase, listCases } from "@/server/services/case.service";
import { createClient } from "@/server/services/client.service";
import { createDeadline, deadlineValidators, requestDeadlineValidation, validateDeadline } from "@/server/services/deadline.service";
import { officeAdminNames } from "@/server/services/members";
import { changeMemberRole } from "@/server/services/membership.service";
import { sendMyMessageFiles } from "@/server/services/portal-plus.service";
import { addMember, makeOrgWithOwner, roleByKey } from "./helpers";

const caseBase = { number: "", legacyNumber: "", title: "Caso", area: "", court: "", courtUnit: "", courtState: "", subject: "", claimValue: "", status: "ACTIVE" as const, phase: "", distributedAt: "", confidential: false, notes: "", responsibleId: "", clientId: "", clientRole: "PLAINTIFF" as const };
const clientBase = { type: "PERSON" as const, status: "ACTIVE" as const, name: "Cliente Lote Sete", tradeName: "", document: "", email: "", phone: "", birthDate: "", tags: "", notes: "", addressZip: "", addressStreet: "", addressNumber: "", addressComplement: "", addressDistrict: "", addressCity: "", addressState: "" };
const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64");

describe("lote 7: perfis, processo sem responsável, avisos de validação e arquivo do portal", () => {
  let A: Awaited<ReturnType<typeof makeOrgWithOwner>>;
  let B: Awaited<ReturnType<typeof makeOrgWithOwner>>;
  let lawyer: Awaited<ReturnType<typeof addMember>>;
  let intern: Awaited<ReturnType<typeof addMember>>;

  beforeAll(async () => {
    A = await makeOrgWithOwner("l7-a");
    B = await makeOrgWithOwner("l7-b");
    lawyer = await addMember(A.org.id, "LAWYER", "l7-law");
    intern = await addMember(A.org.id, "ASSISTANT", "l7-int");
  });

  it("perfil Cliente não é atribuído a membro da equipe", async () => {
    const role = await roleByKey(A.org.id, "CLIENT");
    await expect(changeMemberRole(A.ctx, lawyer.membership.id, role.id)).rejects.toThrow(/ficha/);
  });

  it("nomes antigos de dono e administrador aparecem com o nome novo", () => {
    expect(roleLabel({ key: "OWNER", name: "Proprietário" })).toBe("Sócio (dono)");
    expect(roleLabel({ key: "ADMIN", name: "Administrador" })).toBe("Gerente do escritório");
  });

  it("quem administra: só do próprio escritório", async () => {
    const names = await officeAdminNames(lawyer.ctx);
    expect(names).toContain(A.owner.name);
    expect(names).not.toContain(B.owner.name);
  });

  it("filtro 'sem responsável' respeita o sigilo", async () => {
    const open = (await createCase(A.ctx, { ...caseBase, title: "Aberto sem responsável" })).id;
    const secret = (await createCase(A.ctx, { ...caseBase, title: "Sigiloso sem responsável", confidential: true })).id;
    // o cadastro sempre atribui quem criou; tira o responsável para simular carteira importada
    await db.caseMember.deleteMany({ where: { caseId: { in: [open, secret] } } });
    const mine = await listCases(intern.ctx, { responsibleId: "nenhum" });
    const ids = mine.items.map((c) => c.id);
    expect(ids).not.toContain(secret);
    const all = (await listCases(A.ctx, { responsibleId: "nenhum" })).items.map((c) => c.id);
    expect(all).toContain(open);
  });

  it("aviso de validação: só quem pode validar e enxerga o processo", async () => {
    const due = addDays(todayYmd(A.ctx.timezone), 3);
    const caseId = (await createCase(A.ctx, { ...caseBase, title: "Sigiloso com prazo", confidential: true })).id;
    const id = (await createDeadline(A.ctx, { title: "Prazo sigiloso", caseId, kind: "", startDate: "", days: "", countType: "", dueDate: due, internalDueDate: "", responsibleId: "", notes: "", calculationNote: "" })).id;
    // estagiário fora da equipe não vê o processo, então não vê o prazo
    await expect(deadlineValidators(intern.ctx, id)).rejects.toBeInstanceOf(NotFoundError);
    // quem não é da equipe do processo sigiloso nem administra não recebe o aviso
    const validators = await deadlineValidators(A.ctx, id);
    expect(validators.map((v) => v.id)).not.toContain(lawyer.user.id);
    await db.caseMember.create({ data: { organizationId: A.org.id, caseId, userId: intern.user.id, role: "COLLABORATOR" } });
    const res = await requestDeadlineValidation(intern.ctx, id);
    expect(res.names).toContain(A.owner.name);
    expect(res.names).not.toContain(lawyer.user.name);
    expect(await db.notification.count({ where: { userId: lawyer.user.id, link: `/prazos/${id}` } })).toBe(0);
    await validateDeadline(A.ctx, id);
    await expect(requestDeadlineValidation(intern.ctx, id)).rejects.toBeInstanceOf(ConflictError);
  });

  it("arquivo pela conversa do portal cai nos documentos do próprio cliente", async () => {
    const client = await createClient(A.ctx, clientBase);
    const portal = await addMember(A.org.id, "CLIENT", "l7-cli");
    await db.portalAccount.create({ data: { organizationId: A.org.id, userId: portal.user.id, clientId: client.id } });
    await expect(sendMyMessageFiles(lawyer.ctx, "", [{ name: "foto.png", buffer: PNG }])).rejects.toBeInstanceOf(ForbiddenError);
    await expect(sendMyMessageFiles(portal.ctx, "", [{ name: "script.exe", buffer: PNG }])).rejects.toBeInstanceOf(ValidationError);
    await sendMyMessageFiles(portal.ctx, "Segue o documento", [{ name: "foto.png", buffer: PNG }]);
    expect(await db.document.count({ where: { organizationId: A.org.id, clientId: client.id } })).toBe(1);
    const msg = await db.portalMessage.findFirstOrThrow({ where: { organizationId: A.org.id, clientId: client.id, fromClient: true } });
    expect(msg.body).toContain("foto.png");
  });
});
