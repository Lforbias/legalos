import { describe, expect, it, vi } from "vitest";

vi.mock("@/server/session", () => ({ requireTenant: async () => ({ ctx: { organizationId: "o" } }) }));

import { recordMetadata } from "@/server/record-metadata";

const params = (id: string) => Promise.resolve({ id });
const ID = "3f2b8a10-1c2d-4e5f-8a9b-0c1d2e3f4a5b";

describe("título da aba com o nome do registro", () => {
  it("usa o nome do registro e cai no genérico sem acesso ou com endereço inválido", async () => {
    expect(await recordMetadata("Processo", params(ID), async () => "Despejo")).toEqual({ title: "Despejo" });
    expect(await recordMetadata("Processo", params(ID), async () => { throw new Error("sem acesso"); })).toEqual({ title: "Processo" });
    const load = vi.fn(async () => "x");
    expect(await recordMetadata("Processo", params("abc"), load)).toEqual({ title: "Processo" });
    expect(load).not.toHaveBeenCalled();
  });
});
