import { describe, expect, it } from "vitest";
import { pjeSessionCookies, pjeSessionExpiry, type StoredCookie } from "@/server/robots/pje-session";

const c = (name: string, domain: string, expires = -1): StoredCookie => ({ name, value: "x", domain, path: "/", expires, httpOnly: true, secure: true, sameSite: "Lax" });
const T15 = { origin: "https://pje.trt15.jus.br" };

describe("sessão guardada do PJe", () => {
  it("guarda só cookies do tribunal e do login nacional", () => {
    const kept = pjeSessionCookies([c("JSESSIONID", "pje.trt15.jus.br"), c("KEYCLOAK_IDENTITY", "sso.cloud.pje.jus.br"), c("x", "pje.trt2.jus.br"), c("ga", ".google.com")], T15);
    expect(kept.map((k) => k.name)).toEqual(["JSESSIONID", "KEYCLOAK_IDENTITY"]);
  });

  it("vale até o refresh_token do tribunal; sem ele, a sessão do SSO; sem nada, ~11 h", () => {
    const now = new Date("2026-12-05T08:00:00Z");
    const t = (h: number) => now.getTime() / 1000 + h * 3600;
    expect(pjeSessionExpiry([c("refresh_token", "pje.trt15.jus.br", t(12)), c("KEYCLOAK_SESSION", "sso.cloud.pje.jus.br", t(10))], T15, now).toISOString()).toBe("2026-12-05T20:00:00.000Z");
    expect(pjeSessionExpiry([c("KEYCLOAK_SESSION", "sso.cloud.pje.jus.br", t(10))], T15, now).toISOString()).toBe("2026-12-05T18:00:00.000Z");
    expect(pjeSessionExpiry([], T15, now).toISOString()).toBe("2026-12-05T19:00:00.000Z");
    // cookie "eterno" não estica a sessão além de 13 h
    expect(pjeSessionExpiry([c("refresh_token", "pje.trt15.jus.br", t(9000))], T15, now).toISOString()).toBe("2026-12-05T21:00:00.000Z");
  });
});
