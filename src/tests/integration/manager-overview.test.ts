import { describe, expect, it } from "vitest";
import { db } from "@/lib/db/client";
import { addDays, todayYmd, ymdToDate } from "@/lib/dates/ymd";
import { ForbiddenError } from "@/lib/permissions/check";
import { bandOf, businessDayLater, isComplaint, isPromise, managerOverview } from "@/server/services/manager-overview.service";
import { addMember, makeOrgWithOwner } from "./helpers";

const HOUR = 3_600_000;
/** Quarta-feira, 12h em São Paulo. */
const NOW = new Date("2026-03-11T15:00:00Z");
const ago = (hours: number) => new Date(NOW.getTime() - hours * HOUR);

async function setup() {
  const a = await makeOrgWithOwner("gerencial");
  const organizationId = a.org.id;
  const account = await db.whatsappAccount.create({ data: { organizationId, label: "Escritório", provider: "QR", riskAckAt: new Date() } });
  let n = 0;
  const conv = async (name: string, messages: [string, number, string?, boolean?][], extra: { caseId?: string; serviceStatus?: string } = {}) => {
    const c = await db.whatsappConversation.create({ data: { organizationId, accountId: account.id, waId: `55000000000${++n}`, contactName: name, ...extra } });
    for (const [direction, hours, body, automatic] of messages)
      await db.whatsappMessage.create({ data: { organizationId, conversationId: c.id, direction, status: direction === "IN" ? "RECEIVED" : "SENT", body: body ?? "oi", automatic: !!automatic, createdAt: ago(hours) } });
    return c;
  };
  return { ...a, organizationId, conv };
}

describe("Visão geral do gestor", () => {
  it("regras puras", () => {
    expect([bandOf(HOUR), bandOf(2 * HOUR), bandOf(30 * HOUR), bandOf(100 * HOUR)]).toEqual(["1h", "4h", "3d", "more"]);
    expect(isComplaint("Isso é um ABSURDO, ninguém responde")).toBe(true);
    expect(isComplaint("Bom dia, segue o documento")).toBe(false);
    expect(isPromise("Vou verificar e já te retorno")).toBe(true);
    expect(isPromise("Combinado, obrigado")).toBe(false);
    // Sexta 12h: um dia útil depois é segunda 12h.
    expect(businessDayLater(new Date("2026-03-13T15:00:00Z"), "America/Sao_Paulo").toISOString()).toBe("2026-03-16T15:00:00.000Z");
  });

  it("conta a espera da primeira mensagem sem resposta, aponta riscos e promessas e respeita o sigilo", async () => {
    const a = await setup();
    const org = a.organizationId;
    const today = todayYmd("America/Sao_Paulo", NOW);
    const kase = await db.case.create({ data: { organizationId: org, title: "Caso A" } });
    const secret = await db.case.create({ data: { organizationId: org, title: "Caso sigiloso", confidential: true } });
    await db.deadline.create({ data: { organizationId: org, caseId: kase.id, title: "Contestação", dueDate: ymdToDate(addDays(today, 2)) } });

    // O robô respondeu depois: não conta como resposta. A espera começa em 30 h, não em 2 h.
    const waiting = await a.conv("Contato Um", [["OUT", 50], ["IN", 30, "bom dia"], ["OUT", 29, "menu", true], ["IN", 2, "um absurdo"]], { caseId: kase.id });
    await a.conv("Contato Dois", [["IN", 5], ["OUT", 4, "Vou verificar e te retorno."]]); // hoje: ainda no prazo de 1 dia útil
    const promised = await a.conv("Contato Três", [["IN", 80], ["OUT", 72, "Te envio o documento amanhã."]]);
    await a.conv("Contato Quatro", [["IN", 900], ["OUT", 500, "ficamos no aguardo"]]);
    await a.conv("Contato Cinco", [["IN", 10, "golpe"]], { serviceStatus: "RESOLVED" });
    const hidden = await a.conv("Contato Seis", [["IN", 100, "vou no procon"]], { caseId: secret.id });
    await db.whatsappFollowUp.create({ data: { organizationId: org, conversationId: hidden.id, dueAt: ago(1), note: "ligar" } });
    await db.whatsappSurvey.create({ data: { organizationId: org, conversationId: waiting.id, score: 3, answeredAt: ago(1) } });

    const o = await managerOverview(a.ctx, NOW);
    expect(o.waiting.map((w) => w.name)).toEqual(["Contato Seis", "Contato Um"]);
    expect(o.waiting[1]).toMatchObject({ band: "3d", since: ago(30) });
    expect(o.risks.map((r) => `${r.kind}:${r.name}`).sort()).toEqual(["complaint:Contato Seis", "complaint:Contato Um", "deadline:Contato Um", "nps:Contato Um", "silent:Contato Quatro"]);
    expect(o.promises.map((p) => p.conversationId)).toEqual([promised.id]);
    expect(o.followUps).toHaveLength(1);

    // Gerente sem "organization:manage" e fora da equipe do processo não vê nada da conversa sigilosa.
    const manager = await addMember(org, "ADMIN", "ger");
    const limited = { ...manager.ctx, permissions: new Set([...manager.ctx.permissions].filter((p) => p !== "organization:manage")) };
    const seen = await managerOverview(limited, NOW);
    expect(JSON.stringify(seen)).not.toContain(hidden.id);
    expect(seen.waiting.map((w) => w.name)).toEqual(["Contato Um"]);

    await expect(managerOverview({ ...a.ctx, permissions: new Set(["whatsapp:read"]) }, NOW)).rejects.toThrow(ForbiddenError);
  });
});
