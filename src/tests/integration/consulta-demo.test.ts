import { describe, expect, it, vi } from "vitest";
vi.mock("server-only", () => ({}));
import { acquisitionSummary, sql } from "@/server/audience/store";
import { pedidoDemoSchema, pedirDemoConsulta } from "@/server/audience/consulta-demo";

const pedido = { nome: "Pessoa de Teste", email: "demo@consulta.test", whatsapp: "", escritorio: "", aceite: "on" };

describe("Demonstração pedida pela consulta pública", () => {
  it("exige o aceite", () => {
    expect(pedidoDemoSchema.safeParse({ ...pedido, aceite: undefined }).success).toBe(false);
  });
  it("entra no Comercial como origem consulta, sem duplicar", async () => {
    const p = pedidoDemoSchema.parse(pedido);
    await pedirDemoConsulta(p, null);
    await pedirDemoConsulta(p, null);
    const linhas = await sql<{ tags: string[] }>("SELECT tags FROM com_prospects WHERE email=$1", p.email);
    expect(linhas).toEqual([{ tags: ["origem:consulta"] }]);
    expect((await acquisitionSummary()).find((a) => a.origin === "consulta")?.demos).toBe(1);
  });
});
