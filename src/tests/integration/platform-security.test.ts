import { createHash, randomBytes } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
vi.mock("server-only", () => ({}));
import { db } from "@/lib/db/client";
import { assertPasswordNotPwned, isPasswordPwned } from "@/lib/security/pwned";
import { verifyAuditChain } from "@/server/services/platform-audit-chain.service";
import { reportLeakedToken } from "@/server/services/platform-key-leak.service";
import { audit } from "@/server/services/audit.service";
import { META, makeOrgWithOwner } from "./helpers";

const sha1 = (s: string) => createHash("sha1").update(s).digest("hex").toUpperCase();

describe("segurança: senha vazada, chave vazada e trilha selada", () => {
  it("só 5 caracteres do hash saem, a senha vazada é recusada e a falha do serviço não bloqueia", async () => {
    let url = "";
    const found = (async (u: string) => { url = u; return new Response(`${sha1("senha-ruim-123").slice(5)}:42`); }) as unknown as typeof fetch;
    await expect(assertPasswordNotPwned("senha-ruim-123", "password", found)).rejects.toThrow("vazamentos");
    expect(url.endsWith(`/range/${sha1("senha-ruim-123").slice(0, 5)}`)).toBe(true);
    expect(await isPasswordPwned("outra", found)).toBe(false);
    const down = (async () => { throw new Error("fora do ar"); }) as unknown as typeof fetch;
    expect(await isPasswordPwned("senha-ruim-123", down)).toBe(false);
  });

  it("a própria chave se desativa; segredo errado não desativa nada", async () => {
    const { org, owner: user } = await makeOrgWithOwner("vazou");
    const prefix = randomBytes(4).toString("hex");
    const secret = randomBytes(32).toString("base64url");
    const key = await db.apiKey.create({ data: { organizationId: org.id, name: "Integração", prefix, keyHash: createHash("sha256").update(secret).digest("hex"), scopes: ["cases:read"], createdById: user.id } });
    expect(await reportLeakedToken(`lgos_${prefix}_${randomBytes(32).toString("base64url")}`, META)).toBeNull();
    expect((await db.apiKey.findUniqueOrThrow({ where: { id: key.id } })).revokedAt).toBeNull();
    expect((await reportLeakedToken(`achei: lgos_${prefix}_${secret}`, META))?.alreadyRevoked).toBe(false);
    expect((await db.apiKey.findUniqueOrThrow({ where: { id: key.id } })).revokedAt).not.toBeNull();
  });

  it("apagar um evento selado aparece na conferência", async () => {
    await audit({ action: "teste.selo", meta: META });
    await audit({ action: "teste.selo", meta: META });
    const first = await verifyAuditChain();
    expect(first.total).toBeGreaterThanOrEqual(2);
    const row = await db.auditLog.findFirstOrThrow({ where: { action: "teste.selo" }, orderBy: { createdAt: "desc" } });
    try {
      await db.auditLog.delete({ where: { id: row.id } });
    } catch {
      return; // o banco já impede apagar
    }
    const after = await verifyAuditChain();
    expect(after.problems.map((p) => p.kind)).toContain("apagado");
  });
});
