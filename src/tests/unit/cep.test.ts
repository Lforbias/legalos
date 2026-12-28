import { describe, expect, it, vi } from "vitest";
import { lookupCep } from "@/lib/clients-cep";

describe("endereço pelo CEP", () => {
  it("converte a resposta e não consulta CEP incompleto", async () => {
    const f = vi.fn(async (_url: string) => new Response(JSON.stringify({ cep: "01310100", state: "SP", city: "São Paulo", neighborhood: "Bela Vista", street: "Avenida Paulista" })));
    expect(await lookupCep("01310-100", f as unknown as typeof fetch)).toEqual({ street: "Avenida Paulista", district: "Bela Vista", city: "São Paulo", state: "SP" });
    expect(f.mock.calls[0]![0]).toContain("/01310100");
    expect(await lookupCep("0131", f as unknown as typeof fetch)).toBeNull();
    expect(f).toHaveBeenCalledTimes(1);
  });
  it("falha da consulta não quebra o cadastro", async () => {
    expect(await lookupCep("01310100", (async () => new Response("x", { status: 500 })) as unknown as typeof fetch)).toBeNull();
    expect(await lookupCep("01310100", (async () => { throw new Error("rede"); }) as unknown as typeof fetch)).toBeNull();
  });
});
