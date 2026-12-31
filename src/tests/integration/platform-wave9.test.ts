import { beforeAll, describe, expect, it, vi } from "vitest";
vi.mock("server-only", () => ({}));
import { isOlderVersion, median, missingForStage } from "@/lib/admin/wave9";
import { db } from "@/lib/db/client";
import { ValidationError } from "@/lib/permissions/check";
import { totpCode, totpStep } from "@/lib/security/totp";
import { officeLimitAllows, replayOrReserve, storeResult } from "@/server/services/api-guard";
import { confirmEnrollment, startEnrollment } from "@/server/services/mfa.service";
import { agentVersions, assertStageReady, hiddenSections, priceSurvey, routineGoals, savePriceAnswer, setApiLimit, setHiddenSections, setMinimumAgentVersion, setRoutineGoal } from "@/server/services/platform-wave9.service";
import { createWebhook, rotateWebhookSecret } from "@/server/services/webhook.service";
import type { PlatformCtx } from "@/server/services/platform.service";
import { META, makeOrgWithOwner, makeUser } from "./helpers";

describe("admin: nona onda", () => {
  let office: Awaited<ReturnType<typeof makeOrgWithOwner>>;
  let pc: PlatformCtx;

  beforeAll(async () => {
    process.env.MFA_ENCRYPTION_KEY = Buffer.alloc(32, 9).toString("base64");
    office = await makeOrgWithOwner("w9");
    const admin = await makeUser("w9-admin");
    const e = await startEnrollment(admin.id, admin.email);
    await confirmEnrollment(admin.id, totpCode(e.secret, totpStep()), META);
    await db.platformAdmin.create({ data: { userId: admin.id } });
    pc = { userId: admin.id, meta: META };
  });

  it("requisitos do funil", async () => {
    expect(missingForStage("PROPOSTA", { contacts: 1, decisionMakers: 0, hasNextAction: true })).toMatch(/decide/);
    const p = await db.comProspect.create({ data: { name: `w9 ${Date.now()}`, stage: "CONTATO" } });
    await expect(assertStageReady(p.id, "DEMONSTRACAO")).rejects.toBeInstanceOf(ValidationError);
    await db.comContact.create({ data: { prospectId: p.id, name: "Ana", isDecisionMaker: true } });
    await expect(assertStageReady(p.id, "PROPOSTA")).resolves.toBeUndefined();
    await db.comProspect.delete({ where: { id: p.id } });
  });

  it("repetição segura e limite por escritório", async () => {
    const key = crypto.randomUUID();
    expect((await replayOrReserve(key, "abc", "x")).kind).toBe("new");
    expect(await replayOrReserve(key, "abc", "x")).toMatchObject({ kind: "error", status: 409 });
    await storeResult(key, "abc", 201, "{\"id\":1}");
    expect(await replayOrReserve(key, "abc", "x")).toEqual({ kind: "replay", status: 201, body: "{\"id\":1}" });
    expect(await replayOrReserve(key, "abc", "y")).toMatchObject({ kind: "error", status: 422 });
    await setApiLimit(pc, office.org.id, 1);
    expect(await officeLimitAllows(office.org.id)).toBe(true);
    expect(await officeLimitAllows(office.org.id)).toBe(false);
    await setApiLimit(pc, office.org.id, 0);
    expect(await officeLimitAllows(office.org.id)).toBe(true);
    await expect(setApiLimit(pc, office.org.id, 500)).rejects.toBeInstanceOf(ValidationError);
  });

  it("segredo do webhook trocado guarda o antigo por um dia", async () => {
    const mfa = await startEnrollment(office.owner.id, office.owner.email);
    await confirmEnrollment(office.owner.id, totpCode(mfa.secret, totpStep()), META);
    const w = await createWebhook(office.ctx, { name: "Teste w9", url: "https://exemplo.com.br/w9", events: ["*"] });
    const before = await db.webhookEndpoint.findUniqueOrThrow({ where: { id: w.id } });
    const r = await rotateWebhookSecret(office.ctx, w.id);
    expect(r.secret).not.toBe(w.secret);
    const after = await db.webhookEndpoint.findUniqueOrThrow({ where: { id: w.id } });
    expect(after.previousSecretEnc).toBe(before.secretEnc);
    await expect(rotateWebhookSecret(office.ctx, w.id)).rejects.toThrow(/troca/);
    await db.webhookEndpoint.delete({ where: { id: w.id } });
  });

  it("metas, seções escondidas, versão do agente e preço justo", async () => {
    const [first] = await routineGoals(pc);
    await setRoutineGoal(pc, first!.job, 99);
    expect((await routineGoals(pc)).find((g) => g.job === first!.job)!.goal).toBe(99);
    await setRoutineGoal(pc, first!.job, 0);
    await setHiddenSections(pc, ["numeros", "inexistente"]);
    expect(await hiddenSections(pc)).toEqual(["numeros"]);
    await setHiddenSections(pc, []);
    expect(isOlderVersion("2.0.9", "2.1")).toBe(true);
    expect(isOlderVersion("2.10", "2.9")).toBe(false);
    await setMinimumAgentVersion(pc, "2.1.0");
    const runtime = await db.boxLabRuntime.create({ data: { organizationId: office.org.id, installationId: crypto.randomUUID(), label: "PC w9", sessionState: "closed", agentVersion: "2.0.0" } });
    expect((await agentVersions(pc)).rows.find((r) => r.id === runtime.id)!.old).toBe(true);
    await db.boxLabRuntime.delete({ where: { id: runtime.id } });
    await setMinimumAgentVersion(pc, "");
    expect(median([1, 3, 10])).toBe(3);
    await expect(savePriceAnswer({ tooCheap: 100, cheap: 50, expensive: 200, tooExpensive: 300, teamSize: "2 a 5" })).rejects.toBeInstanceOf(ValidationError);
    await savePriceAnswer({ tooCheap: 50, cheap: 100, expensive: 200, tooExpensive: 300, teamSize: "2 a 5" });
    expect((await priceSurvey(pc)).find((r) => r.size === "2 a 5")!.answers).toBeGreaterThan(0);
  });
});
