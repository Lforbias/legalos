import { describe, expect, it } from "vitest";
import { getPjeTarget, PJE_TARGETS } from "@/lib/robots/pje/targets";

describe("tribunais com firewall rígido", () => {
  it("só o TRF3 abre no modo compatível (headless novo, sem HTTP/2)", () => {
    expect(getPjeTarget("trf3-1g")?.strictFirewall).toBe(true);
    expect(getPjeTarget("trf3-2g")?.strictFirewall).toBe(true);
    expect(PJE_TARGETS.filter((t) => t.strictFirewall).map((t) => t.key).sort()).toEqual(["trf3-1g", "trf3-2g"]);
  });
});
