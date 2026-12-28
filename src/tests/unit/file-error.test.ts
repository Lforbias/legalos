import { describe, expect, it } from "vitest";
import { fileError } from "@/server/http";

const req = (accept: string) => new Request("https://example.test/api/documents/x", { headers: { accept } });

describe("erro ao abrir arquivo", () => {
  it("no navegador mostra uma página com a saída, sem HTML injetado", async () => {
    const res = fileError(req("text/html,application/xhtml+xml"), 410, "Arquivo <b> indisponível.", [{ href: "/documentos/x", label: "Enviar outra vez" }]);
    expect(res.status).toBe(410);
    expect(res.headers.get("content-type")).toContain("text/html");
    const html = await res.text();
    expect(html).toContain("Arquivo &lt;b&gt; indisponível.");
    expect(html).toContain('href="/documentos/x"');
  });
  it("sessão vencida oferece entrar de novo", async () => {
    expect(await fileError(req("text/html"), 401, "Sessão inválida ou expirada.").text()).toContain("/login?motivo=sessao");
  });
  it("para programas continua JSON", async () => {
    expect(await fileError(req("*/*"), 404, "Documento não encontrado.").json()).toEqual({ error: "Documento não encontrado." });
  });
});
