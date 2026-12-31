import { describe, expect, it } from "vitest";
import { staleReason } from "@/lib/comercial/stale";
import { discoverExpiries, jwtExpiry, publicHost } from "@/server/services/platform-expiry.service";

const jwt = (payload: object) => `eyJhbGciOiJIUzI1NiJ9.${Buffer.from(JSON.stringify(payload)).toString("base64url")}.assinatura`;
const now = new Date("2026-12-30T15:00:00Z");

describe("chaves e prazos: descoberta automática", () => {
  it("lê só a validade de chaves JWT e ignora o resto", () => {
    expect(jwtExpiry(jwt({ exp: 1_800_000_000 }))?.getTime()).toBe(1_800_000_000_000);
    expect(jwtExpiry(jwt({}))).toBeNull();
    expect(jwtExpiry("chave-comum")).toBeNull();
  });

  it("acha o domínio do endereço público e ignora o local", () => {
    expect(publicHost("https://app.exemplo.com.br")).toEqual({ host: "app.exemplo.com.br", domain: "exemplo.com.br", https: true });
    expect(publicHost("https://app.exemplo.io")?.domain).toBe("exemplo.io");
    expect(publicHost("http://localhost:3000")).toBeNull();
    expect(publicHost("http://127.0.0.1")).toBeNull();
  });

  it("monta a lista sem nunca devolver o valor da chave", async () => {
    const secret = jwt({ exp: Math.floor(Date.parse("2027-01-10T12:00:00Z") / 1000) });
    const fetchImpl = (async () => new Response(JSON.stringify({ events: [{ eventAction: "expiration", eventDate: "2026-12-01T00:00:00Z" }] }))) as unknown as typeof fetch;
    const items = await discoverExpiries({ env: { APP_URL: "https://app.exemplo.com.br", WHATSAPP_TOKEN: secret }, now, fetchImpl, tlsValidTo: async () => null });
    expect(items.map((i) => [i.kind, i.state, i.daysLeft])).toEqual([["CERTIFICADO", "desconhecido", null], ["DOMINIO", "vencido", -29], ["TOKEN", "perto", 11]]);
    expect(JSON.stringify(items)).not.toContain(secret);
  });

  it("frase do negócio parado", () => {
    expect(staleReason({ idleDays: 1, neverContacted: false, idle: true, noNextStep: true })).toBe("sem contato há 1 dia · sem próximo passo");
    expect(staleReason({ idleDays: 9, neverContacted: true, idle: true, noNextStep: false })).toBe("sem nenhum contato há 9 dias");
  });
});
