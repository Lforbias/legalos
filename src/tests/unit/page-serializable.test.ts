import { describe, expect, it } from "vitest";
import { pageSerializable } from "@/lib/robots/pje/signature";

describe("pageSerializable", () => {
  it("função com __name no meio (como o tsx gera) roda isolada", () => {
    const compiled = new Function("return function (x) { const dobro = __name((v) => v * 2, 'dobro'); return dobro(x); }")() as (x: number) => number;
    const isolated = new Function(`return (${pageSerializable(compiled).toString()})`)() as (x: number) => number;
    expect(isolated(21)).toBe(42);
  });
});
