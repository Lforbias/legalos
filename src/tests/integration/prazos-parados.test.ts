import { beforeAll, describe, expect, it } from "vitest";
import { db } from "@/lib/db/client";
import { ForbiddenError, ValidationError } from "@/lib/permissions/check";
import { prospectSchema } from "@/lib/comercial/schemas";
import * as com from "@/server/services/comercial.service";
import { createExpiry, deleteExpiry, listExpiries, renewExpiry } from "@/server/services/platform-expiry.service";
import type { PlatformCtx } from "@/server/services/platform.service";
import { makeUser, META } from "./helpers";

const DAY = 86_400_000;
const withMfa = (userId: string) => db.userMfa.create({ data: { userId, secretEnc: "x", enabledAt: new Date() } });
const P = (name: string, extra: Record<string, unknown> = {}) => prospectSchema.parse({ name, ...extra });

describe("prazos da plataforma e negócio parado", () => {
  let pc: PlatformCtx;
  let mgr: com.ComCtx;
  let seller: com.ComCtx;
  let stranger: PlatformCtx;

  beforeAll(async () => {
    const admin = await makeUser("prazo-admin");
    await db.platformAdmin.create({ data: { userId: admin.id } });
    await withMfa(admin.id);
    const s = await makeUser("prazo-seller");
    await withMfa(s.id);
    await db.comMember.create({ data: { userId: s.id, role: "VENDEDOR" } });
    pc = { userId: admin.id, meta: META };
    stranger = { userId: s.id, meta: META };
    mgr = (await com.resolveComContext(admin.id, META)) as com.ComCtx;
    seller = (await com.resolveComContext(s.id, META)) as com.ComCtx;
  });

  it("só o administrador mexe nos prazos; guarda nome e data, avisa antes e recusa chave colada", async () => {
    const input = { name: "Token do WhatsApp", kind: "TOKEN" as const, expiresOn: "2027-01-10", warnDays: 30 };
    await expect(createExpiry(stranger, input)).rejects.toBeInstanceOf(ForbiddenError);
    await expect(listExpiries(stranger, { env: {} })).rejects.toBeInstanceOf(ForbiddenError);
    await expect(createExpiry(pc, { ...input, name: "EAAGm0PX4ZCpsBAKZCqZC1234567890abc" })).rejects.toBeInstanceOf(ValidationError);
    await expect(createExpiry(pc, { ...input, expiresOn: "2027-02-31" })).rejects.toBeInstanceOf(ValidationError);
    const row = await createExpiry(pc, input);
    const now = new Date("2026-12-30T15:00:00Z");
    expect(await listExpiries(pc, { env: {}, now })).toMatchObject([{ id: row.id, state: "perto", daysLeft: 11 }]);
    await renewExpiry(pc, row.id, "2028-01-10");
    expect((await listExpiries(pc, { env: {}, now }))[0]).toMatchObject({ state: "ok", expiresOn: "2028-01-10" });
    await expect(deleteExpiry(stranger, row.id)).rejects.toBeInstanceOf(ForbiddenError);
    await deleteExpiry(pc, row.id);
    expect(await listExpiries(pc, { env: {} })).toEqual([]);
  });

  it("destaca quem está sem contato ou sem próximo passo, com limite ajustável só pela gerência", async () => {
    const soon = new Date(Date.now() + 3 * DAY);
    const make = async (name: string, stage: "IDENTIFICADO" | "CONTATO" | "GANHO", extra: Record<string, unknown> = {}) => {
      const p = await com.createProspect(seller, P(name, extra));
      await db.comProspect.update({ where: { id: p.id }, data: { stage, createdAt: new Date(Date.now() - 20 * DAY), nextActionAt: name === "Sem passo" ? null : soon } });
      return p.id;
    };
    const old = await make("Sem contato", "CONTATO");
    const noStep = await make("Sem passo", "CONTATO");
    const fresh = await make("Em dia", "CONTATO");
    await make("Só na lista", "IDENTIFICADO");
    await make("Já ganho", "GANHO");
    await make("Não contatar", "CONTATO", { doNotContact: true });
    await db.comActivity.create({ data: { prospectId: fresh, kind: "LIGACAO", summary: "ok" } });
    await db.comActivity.create({ data: { prospectId: noStep, kind: "WHATSAPP", summary: "ok" } });
    // anotação não conta como contato
    await db.comActivity.create({ data: { prospectId: old, kind: "NOTA", summary: "lembrete" } });

    // o banco é compartilhado com os outros testes: olha só os escritórios deste vendedor
    const mine = async () => (await com.stalledDeals(seller)).rows.filter((x) => x.ownerId === seller.userId);
    const r = await com.stalledDeals(seller);
    expect(r.limit).toBe(7);
    expect(await mine()).toMatchObject([
      { id: old, idle: true, neverContacted: true, noNextStep: false, idleDays: 20 },
      { id: noStep, idle: false, noNextStep: true },
    ]);
    await expect(com.saveStaleDays(seller, 30)).rejects.toBeInstanceOf(ForbiddenError);
    await expect(com.saveStaleDays(mgr, 0)).rejects.toBeInstanceOf(ValidationError);
    await com.saveStaleDays(mgr, 30);
    expect((await mine()).map((x) => x.id)).toEqual([noStep]);
  });
});
