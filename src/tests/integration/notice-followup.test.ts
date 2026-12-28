import { beforeAll, describe, expect, it, vi } from "vitest";
import { db } from "@/lib/db/client";
import { ForbiddenError, ValidationError } from "@/lib/permissions/check";
import { runJudicialAlerts } from "@/server/services/judicial-alerts.service";
import { noticeFollowup, setEscalationDays } from "@/server/services/notice-followup.service";
import { addMember, makeOrgWithOwner } from "./helpers";

// só para o e-mail entrar na fila; nada é enviado (a fila não roda no teste)
vi.mock("@/lib/mail/mailer", async (load) => ({ ...await load<typeof import("@/lib/mail/mailer")>(), getMailer: () => ({ delivers: true, send: async () => undefined }) }));

// 2026-03: seg 09, ter 10, qua 11, sex 13, sáb 14, seg 16, ter 17 (sem feriado nacional)
const at = (day: string, hour = "10:00") => new Date(`2026-03-${day}T${hour}:00-03:00`);

describe("intimação sem destino: cobrança das paradas e fechamento do dia", () => {
  let A: Awaited<ReturnType<typeof makeOrgWithOwner>>;
  let B: Awaited<ReturnType<typeof makeOrgWithOwner>>;
  let lawyer: Awaited<ReturnType<typeof addMember>>;
  let seq = 0;
  const notice = (createdAt: Date, extra: Record<string, unknown> = {}) =>
    db.courtNotice.create({ data: { organizationId: A.org.id, source: "IMPORTED", sourceSystem: "djen", originKind: "DJEN_PUBLICATION", title: `Publicação ${++seq}`, content: "x", receivedAt: createdAt, createdAt, contentHash: `f-${Date.now()}-${seq}`, ...extra } });
  const of = (kind: string) => db.notification.findMany({ where: { organizationId: A.org.id, kind } });

  beforeAll(async () => {
    A = await makeOrgWithOwner("followup-a");
    B = await makeOrgWithOwner("followup-b");
    lawyer = await addMember(A.org.id, "LAWYER", "followup-law");
    await notice(at("13")); // sexta, sem destino
    const withTask = await notice(at("13"));
    await db.task.create({ data: { organizationId: A.org.id, title: "Responder", sourceNoticeId: withTask.id, createdById: A.ctx.userId, createdAt: at("17", "09:00") } });
    await notice(at("13"), { status: "PROCESSED", processedAt: at("17", "09:30") });
    await notice(at("17", "08:00")); // recebida hoje
    await notice(at("13"), { snoozedUntil: new Date("2026-04-01T00:00:00Z") });
  });

  it("conta recebidas, tratadas e faltam; só cobra depois do limite em dias úteis", async () => {
    // sexta + 1 dia útil = segunda: na segunda ainda está no prazo, na terça está parada
    expect(await noticeFollowup(A.ctx, at("16"))).toMatchObject({ stalledTotal: 0 });
    const f = await noticeFollowup(A.ctx, at("17"));
    expect(f).toMatchObject({ received: 1, treated: 2, pending: 3, limitDays: 1, stalledTotal: 1 });
    expect(f.stalled[0]).toMatchObject({ title: "Publicação 1", arrivedOn: "2026-03-13", responsible: null });
    expect(await noticeFollowup(B.ctx, at("17"))).toMatchObject({ received: 0, treated: 0, pending: 0, stalledTotal: 0 });
  });

  it("avisa só quem administra, uma vez por dia, e nunca cria prazo", async () => {
    await runJudicialAlerts(at("14", "09:00")); // sábado: nada
    expect(await of("judicial.stalled")).toHaveLength(0);
    await runJudicialAlerts(at("17", "09:00"));
    await runJudicialAlerts(at("17", "09:15"));
    const stalled = await of("judicial.stalled");
    expect(stalled.map((n) => n.userId)).toEqual([A.ctx.userId]);
    expect(await of("judicial.closing")).toHaveLength(0);
    expect(await db.mailOutbox.count({ where: { organizationId: A.org.id, dedupeKey: stalled[0]!.dedupeKey } })).toBe(1);

    await runJudicialAlerts(at("17", "18:05"));
    await runJudicialAlerts(at("17", "18:20"));
    const closing = await of("judicial.closing");
    expect(closing).toHaveLength(1);
    expect(closing[0]!.body).toContain("Recebidas hoje: 1 · tratadas hoje: 2 · faltam: 3");
    expect(await db.deadline.count({ where: { organizationId: A.org.id } })).toBe(0);
  }, 90_000); // roda a rotina em todos os escritórios deixados pela suíte

  it("limite: só administrador altera, 0 desliga e as outras preferências ficam", async () => {
    await db.organization.update({ where: { id: A.org.id }, data: { settings: { outra: 1 } } });
    await expect(setEscalationDays(lawyer.ctx, 3)).rejects.toBeInstanceOf(ForbiddenError);
    await expect(setEscalationDays(A.ctx, 31)).rejects.toBeInstanceOf(ValidationError);
    await setEscalationDays(A.ctx, 0);
    expect(await noticeFollowup(A.ctx, at("17"))).toMatchObject({ limitDays: 0, stalledTotal: 0, pending: 3 });
    expect((await db.organization.findUniqueOrThrow({ where: { id: A.org.id } })).settings).toEqual({ outra: 1, noticeEscalationDays: 0 });
  });
});

describe("publicação gêmea (Diário × PJe/eproc)", () => {
  it("o destino de uma via vale para a outra, um a um", async () => {
    const o = await makeOrgWithOwner("followup-twin");
    const org = o.org.id;
    const c = await db.case.create({ data: { organizationId: org, title: "Gêmeas" } });
    let n = 0;
    const notice = (sourceSystem: "djen" | "pje", day: string) =>
      db.courtNotice.create({ data: { organizationId: org, caseId: c.id, source: "IMPORTED", sourceSystem, originKind: sourceSystem === "djen" ? "DJEN_PUBLICATION" : "PRIVATE_COMMUNICATION", title: `${sourceSystem} ${day}`, content: "x", publishedAt: new Date(`2026-03-${day}T00:00:00Z`), receivedAt: at(day), createdAt: at(day), contentHash: `tw-${Date.now()}-${++n}` } });
    const djen = await notice("djen", "09");
    await notice("pje", "09");
    await notice("pje", "13"); // outro ato da mesma semana
    await db.task.create({ data: { organizationId: org, title: "Responder", sourceNoticeId: djen.id, createdById: o.ctx.userId, createdAt: at("10") } });
    const f = await noticeFollowup(o.ctx, at("17"));
    expect(f).toMatchObject({ pending: 1, stalledTotal: 1 });
    expect(f.stalled[0]!.title).toBe("pje 13");
  });
});
