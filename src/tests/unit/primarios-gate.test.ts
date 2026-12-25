import { describe, expect, it } from "vitest";
import { primariosAccess, primariosRewrite } from "@/lib/primarios/gate";

const env = { PRIMARIOS_ORG_ID: "org-1", PRIMARIOS_SEGREDO: "s".repeat(32) };
const tenant = (organizationId: string, permissions: string[]) => ({ ctx: { organizationId, permissions: new Set(permissions) } }) as never;

describe("porta do Primários", () => {
  it("só abre para quem administra o escritório configurado", () => {
    expect(primariosAccess(tenant("org-1", ["organization:manage"]), env)).toMatchObject({ url: "http://primarios:3200" });
    expect(primariosAccess(null, env)).toBeNull();
    expect(primariosAccess(tenant("org-2", ["organization:manage"]), env)).toBeNull();
    expect(primariosAccess(tenant("org-1", ["cases:read"]), env)).toBeNull();
  });
  it("fica fechada sem escritório ou com segredo fraco", () => {
    const admin = tenant("org-1", ["organization:manage"]);
    expect(primariosAccess(admin, {})).toBeNull();
    expect(primariosAccess(admin, { ...env, PRIMARIOS_SEGREDO: "curto" })).toBeNull();
  });
  it("põe o nonce nos scripts", () => {
    expect(primariosRewrite("<script>a</script>", 'abc="x')).toBe('<script nonce="abc=x">a</script>');
  });
});
