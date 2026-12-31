import { beforeAll, describe, expect, it, vi } from "vitest";
vi.mock("server-only", () => ({}));
import { readQuota } from "@/lib/ai/quota";
import { db } from "@/lib/db/client";
import { ValidationError } from "@/lib/permissions/check";
import { totpCode, totpStep } from "@/lib/security/totp";
import { confirmEnrollment, startEnrollment } from "@/server/services/mfa.service";
import { addDomain, listDomains, removeDomain, suggestedOffice, verifyDomain } from "@/server/services/office-domain.service";
import type { PlatformCtx } from "@/server/services/platform.service";
import { META, makeOrgWithOwner, makeUser } from "./helpers";

describe("admin: décima terceira onda", () => {
  let office: Awaited<ReturnType<typeof makeOrgWithOwner>>;
  let pc: PlatformCtx;

  beforeAll(async () => {
    process.env.MFA_ENCRYPTION_KEY = Buffer.alloc(32, 9).toString("base64");
    office = await makeOrgWithOwner("w13");
    const admin = await makeUser("w13-admin");
    const e = await startEnrollment(admin.id, admin.email);
    await confirmEnrollment(admin.id, totpCode(e.secret, totpStep()), META);
    await db.platformAdmin.create({ data: { userId: admin.id } });
    pc = { userId: admin.id, meta: META };
  });

  it("domínio só vale depois de conferido e só para e-mail confirmado", async () => {
    const person = await makeUser("w13-pessoa");
    const domain = `w13-${Date.now()}.adv.br`;
    await db.user.update({ where: { id: person.id }, data: { email: `ana@${domain}`, emailVerifiedAt: new Date() } });
    await expect(addDomain(pc, office.org.id, "gmail.com")).rejects.toBeInstanceOf(ValidationError);
    await addDomain(pc, office.org.id, domain);
    expect(await suggestedOffice(person.id)).toBeNull();
    await expect(verifyDomain(pc, office.org.id, async () => [["outra coisa"]])).rejects.toBeInstanceOf(ValidationError);
    const token = (await listDomains(pc)).rows.find((r) => r.organizationId === office.org.id)!.token;
    await verifyDomain(pc, office.org.id, async () => [[token]]);
    expect(await suggestedOffice(person.id)).toBe(office.org.name);
    await db.user.update({ where: { id: person.id }, data: { emailVerifiedAt: null } });
    expect(await suggestedOffice(person.id)).toBeNull();
    await removeDomain(pc, office.org.id);
  });

  it("lê a cota dos cabeçalhos", () => {
    expect(readQuota(new Headers({ "x-ratelimit-limit-requests": "100", "x-ratelimit-remaining-requests": "5" }))).toEqual([{ kind: "pedidos", limit: 100, remaining: 5 }]);
    expect(readQuota(new Headers())).toEqual([]);
  });
});
