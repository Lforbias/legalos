import { beforeAll, describe, expect, it, vi } from "vitest";
vi.mock("server-only", () => ({}));
const sent: { to: string; text: string }[] = [];
let delivers = true;
vi.mock("@/lib/mail/mailer", async (load) => ({
  ...(await load<typeof import("@/lib/mail/mailer")>()),
  getMailer: () => ({ name: "teste", delivers: true, send: async () => {} }),
  sendMailSafe: async (m: { to: string; text: string }) => { if (delivers) sent.push(m); return { delivered: delivers }; },
}));
import { db } from "@/lib/db/client";
import { ConflictError, ForbiddenError, ValidationError } from "@/lib/permissions/check";
import { totpCode, totpStep } from "@/lib/security/totp";
import { confirmEnrollment, startEnrollment } from "@/server/services/mfa.service";
import { listOrganizations, platformOverview, type PlatformCtx } from "@/server/services/platform.service";
import { milestoneReport, setActivationMilestone, setDailyDigestEnabled, setOrganizationTestAccount } from "@/server/services/platform-metrics.service";
import { buildDigest, runDailyDigest } from "@/server/services/platform-digest.service";
import { getWelcomeFunnelMetrics } from "@/server/services/welcome-onboarding.service";
import { META, makeOrgWithOwner, makeUser } from "./helpers";

describe("números do admin: contas de teste, marco e resumo do dia", () => {
  let real: Awaited<ReturnType<typeof makeOrgWithOwner>>;
  let fake: Awaited<ReturnType<typeof makeOrgWithOwner>>;
  let pc: PlatformCtx;

  beforeAll(async () => {
    process.env.MFA_ENCRYPTION_KEY = Buffer.alloc(32, 9).toString("base64");
    real = await makeOrgWithOwner("met-real");
    fake = await makeOrgWithOwner("met-teste");
    const admin = await makeUser("met-admin");
    const e = await startEnrollment(admin.id, admin.email);
    await confirmEnrollment(admin.id, totpCode(e.secret, totpStep()), META);
    await db.platformAdmin.create({ data: { userId: admin.id } });
    pc = { userId: admin.id, meta: META };
  });

  it("conta de teste sai dos números e volta ao desmarcar, com auditoria", async () => {
    const before = await platformOverview(pc);
    await setOrganizationTestAccount(pc, fake.org.id, true);
    await expect(setOrganizationTestAccount(pc, fake.org.id, true)).rejects.toBeInstanceOf(ConflictError);
    const after = await platformOverview(pc);
    expect(after.organizations.total).toBe(before.organizations.total - 1);
    expect(after.users.active).toBe(before.users.active - 1);
    const list = await listOrganizations(pc);
    expect(list.testTotal).toBe(1);
    expect((await listOrganizations(pc, { status: "test" })).items.map((o) => o.id)).toEqual([fake.org.id]);
    await expect(getWelcomeFunnelMetrics(pc)).resolves.toBeDefined();
    expect(await db.auditLog.count({ where: { action: "platform.org_test_mark", resourceId: fake.org.id } })).toBe(1);
  });

  it("quem não é administrador é barrado", async () => {
    const bad: PlatformCtx = { userId: real.owner.id, meta: META };
    await expect(setOrganizationTestAccount(bad, real.org.id, true)).rejects.toBeInstanceOf(ForbiddenError);
    await expect(setActivationMilestone(bad, "client")).rejects.toBeInstanceOf(ForbiddenError);
    await expect(setDailyDigestEnabled(bad, true)).rejects.toBeInstanceOf(ForbiddenError);
    await expect(milestoneReport(bad)).rejects.toBeInstanceOf(ForbiddenError);
  });

  it("marco: mostra quem atingiu e quando, sem contas de teste, para todos os marcos", async () => {
    expect(await milestoneReport(pc)).toBeNull();
    await expect(setActivationMilestone(pc, "toString")).rejects.toBeInstanceOf(ValidationError);
    for (const key of ["client", "case", "deadline", "task", "document", "message", "finance", "team"]) {
      await setActivationMilestone(pc, key);
      expect([key, (await milestoneReport(pc))!.reached.map((x) => x.id).filter((id) => id === real.org.id)]).toEqual([key, []]);
    }
    await db.client.create({ data: { organizationId: real.org.id, name: "Fulano", type: "PERSON" } });
    await db.client.create({ data: { organizationId: fake.org.id, name: "Teste", type: "PERSON" } });
    await setActivationMilestone(pc, "client");
    const r = (await milestoneReport(pc))!;
    expect(r.reached.map((x) => x.id)).toContain(real.org.id); // outros arquivos de teste usam o mesmo banco
    expect(r.reached.map((x) => x.id)).not.toContain(fake.org.id);
    expect(r.reached.find((x) => x.id === real.org.id)!.days).toBe(0);
    expect(r.pending.map((x) => x.id)).not.toContain(fake.org.id);
  });

  it("resumo: desligado não envia; ligado envia uma vez por dia, só contagens", async () => {
    const day = new Intl.DateTimeFormat("en-CA", { timeZone: "America/Sao_Paulo" }).format(new Date(Date.now() + 86_400_000));
    const early = new Date(`${day}T07:00:00-03:00`);
    const later = new Date(`${day}T09:00:00-03:00`);
    expect((await runDailyDigest(later)).reason).toBe("desligado");
    await setDailyDigestEnabled(pc, true);
    expect((await runDailyDigest(early)).reason).toBe("cedo");
    delivers = false;
    expect((await runDailyDigest(later)).reason).toBe("falhou");
    delivers = true;
    sent.length = 0; // descarta os e-mails de outros fluxos, anteriores ao resumo
    const [a, b] = await Promise.all([runDailyDigest(later), runDailyDigest(later)]);
    const admins = await db.platformAdmin.count({ where: { user: { disabledAt: null } } });
    expect([a.sent, b.sent].sort((x, y) => x - y)).toEqual([0, admins]);
    expect((await runDailyDigest(later)).reason).toBe("ja_enviado");
    expect(sent).toHaveLength(admins);
    expect(sent[0]!.text).toContain("Escritórios novos");
    expect(sent[0]!.text).not.toContain("met-real");
    const d = await buildDigest(new Date());
    expect(d.entrou.find(([l]) => l === "Escritórios novos")![1]).toBeGreaterThanOrEqual(1); // o banco é dividido com outros testes
  });
});
