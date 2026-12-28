import { describe, expect, it } from "vitest";
import type { LoginOutcome } from "@/lib/robots/pje/login";
import { MAX_ATTEMPTS, mapOutcome, retryWaitMs, transientDelayMs } from "@/lib/robots/pje/outcome";
import { readProxyUrl } from "@/lib/robots/proxy";

const net: LoginOutcome = { ok: false, code: "NETWORK", message: "caiu", retryable: true, signature: null };

describe("constância do robô", () => {
  it("espera cresce a cada falha seguida e para em 6 h", () => {
    expect([0, 1, 2, 3, 4, 5, 50].map((n) => transientDelayMs(n) / 60_000)).toEqual([2, 2, 4, 30, 120, 360, 360]);
  });
  it("falha passageira não tira da agenda quem já entrou", () => {
    expect(mapOutcome(net, MAX_ATTEMPTS, "PJe", { everConnected: true })).toMatchObject({ accessStatus: "CONNECTED", jobStatus: "FAILED", transient: true });
    expect(mapOutcome(net, MAX_ATTEMPTS)).toMatchObject({ accessStatus: "ERROR", transient: true });
    expect(mapOutcome(net, 1)).toMatchObject({ retry: true, transient: true });
  });
  it("toda repetição espera, mesmo sem a marca de falha passageira", () => {
    expect(retryWaitMs({ retry: true, retryInMs: 15 * 60_000 }, 0)).toBe(15 * 60_000);
    expect(retryWaitMs({ retry: true }, 0)).toBe(2 * 60_000);
    expect(retryWaitMs({ transient: true }, 5, 30 * 60_000)).toBe(30 * 60_000);
    expect(retryWaitMs({}, 5)).toBe(0);
  });
  it("proxy malformado devolve o erro em vez de lançar", () => {
    for (const raw of ["não é url", "http://host-sem-porta", "http://u:100%@proxy.example:8080"]) {
      const r = readProxyUrl(raw);
      expect(r.proxy).toBeNull();
      expect(r.error).toMatch(/ROBOT_PJE_PROXY/);
    }
    expect(readProxyUrl("").error).toBeNull();
    expect(readProxyUrl("http://u:p@proxy.example:8080").proxy?.server).toBe("http://proxy.example:8080");
  });
});
