import { describe, expect, it } from "vitest";
import { db } from "@/lib/db/client";
import { guruAssignees } from "@/server/services/guru-assignees.service";
import { addMember, makeOrgWithOwner } from "./helpers";

const HEAD = "Autor;Chat;Nº do Chat;Chat_ID;Tipo;Status;Criado em;Enviado em;Texto;Link";
const line = (author: string, phone: string, day: string) => `${author};Contato;${phone};x;chat;Enviada;${day}-12-2026 10:00:00;${day}-12-2026 10:00:00;oi ${author} ${day};`;

describe("Responsáveis pelo relatório do ChatGuru", () => {
  it("mostra a prévia, grava só quem está sem e aceita a escolha dos nomes", async () => {
    const a = await makeOrgWithOwner("guru");
    const org = a.org.id;
    const lawyer = await addMember(org, "LAWYER", "adv");
    const account = await db.whatsappAccount.create({ data: { organizationId: org, label: "Escritório", provider: "QR", riskAckAt: new Date() } });
    const conv = (waId: string, assignedToId?: string) => db.whatsappConversation.create({ data: { organizationId: org, accountId: account.id, waId, assignedToId, lastMessageAt: new Date() } });
    const free = await conv("5571999990001");
    const taken = await conv("5571999990002", a.ctx.userId);
    const csv = [
      HEAD,
      line("Apelido Fora", "+55 (71) 99999-0001", "01"), line("Apelido Fora", "+55 (71) 99999-0001", "02"),
      line("N/D", "+55 (71) 99999-0001", "03"), line("Apelido Fora", "+55 (71) 99999-0002", "01"), line("Apelido Fora", "+55 (71) 99999-0003", "01"),
    ].join("\n");

    const blind = await guruAssignees(a.ctx, { csv, map: {}, apply: true });
    expect(blind.applied).toBe(0);
    expect(blind.skipped).toMatchObject({ noPerson: 1, alreadyAssigned: 1, notInLegalos: 1 });

    const map = { "Apelido Fora": lawyer.ctx.userId };
    const preview = await guruAssignees(a.ctx, { csv, map, apply: false });
    expect(preview.rows.map((r) => r.conversationId)).toEqual([free.id]);
    expect((await db.whatsappConversation.findUniqueOrThrow({ where: { id: free.id } })).assignedToId).toBeNull();

    expect((await guruAssignees(a.ctx, { csv, map, apply: true })).applied).toBe(1);
    expect((await db.whatsappConversation.findUniqueOrThrow({ where: { id: free.id } })).assignedToId).toBe(lawyer.ctx.userId);
    expect((await db.whatsappConversation.findUniqueOrThrow({ where: { id: taken.id } })).assignedToId).toBe(a.ctx.userId);
    await expect(guruAssignees(lawyer.ctx, { csv, map, apply: true })).rejects.toThrow();
  });
});
