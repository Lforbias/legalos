import { describe, expect, it } from "vitest";
import { devSkipsMfa } from "@/lib/security/dev-mfa";

const ok = { LEGALOS_DEV_SKIP_MFA: "1", NODE_ENV: "development", APP_URL: "http://localhost:3400", DATABASE_URL: "postgresql://u@127.0.0.1:5432/teste" };

describe("dispensa de duas etapas", () => {
  it("vale só com tudo local e a chave ligada", () => expect(devSkipsMfa(ok)).toBe(true));
  it("nunca em produção, endereço público, banco remoto ou sem a chave", () => {
    for (const over of [{ NODE_ENV: "production" }, { NODE_ENV: "test" }, { APP_URL: "https://legalossync.tech" }, { DATABASE_URL: "postgresql://u@db.exemplo.com/x" }, { LEGALOS_DEV_SKIP_MFA: undefined }, { APP_URL: "http://localhost.exemplo.com" }])
      expect(devSkipsMfa({ ...ok, ...over })).toBe(false);
  });
});
