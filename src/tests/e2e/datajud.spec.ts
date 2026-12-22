import { expect, test } from "@playwright/test";
import { completeWelcomeOnboarding } from "./support/welcome";

const password = "SenhaForte123";
const uid = () => Math.random().toString(36).slice(2, 8);

test("DataJud vem ligado com a chave pública do CNJ: integrações oferece testar e desligar, sem cadastro de chave", async ({ page }) => {
  const id = uid();
  await page.goto("/register");
  await page.getByLabel("Nome completo").fill(`Dona dj${id}`);
  await page.getByLabel("E-mail").fill(`dona-dj-${id}@example.test`);
  await page.getByLabel("Senha", { exact: true }).fill(password);
  await page.getByRole("button", { name: "Criar conta" }).click();
  await completeWelcomeOnboarding(page, `Banca dj ${id}`);
  await expect(page.getByRole("heading", { name: /Bom dia/ })).toBeVisible();

  await page.goto("/integracoes");
  await expect(page.getByRole("heading", { name: "Integrações" })).toBeVisible();
  await expect(page.getByText(/chave pública do CNJ já vem configurada/)).toBeVisible();
  await expect(page.getByRole("button", { name: "Desligar DataJud neste escritório" })).toBeVisible();
  await expect(page.getByLabel("Chave pública do DataJud", { exact: true })).toHaveCount(0);

  await page.goto("/processos/novo");
  await page.getByLabel("Título do caso ou processo").fill(`Caso DJ ${id}`);
  await page.getByRole("button", { name: "Cadastrar caso ou processo" }).click();
  await expect(page.getByRole("heading", { name: `Caso DJ ${id}` })).toBeVisible();
});

test("DataJud: falha externa aparece sem referência genérica e último teste persiste", async ({ page }) => {
  const http = await import("node:http");
  let status = 503;
  let body: object = { error: "resposta-do-provedor-nao-deve-ser-exibida" };
  let authorization = "";
  const server = http.createServer((req, res) => {
    authorization = req.headers.authorization ?? "";
    req.resume(); req.on("end", () => { res.writeHead(status, { "content-type": "application/json" }); res.end(JSON.stringify(body)); });
  });
  await new Promise<void>(resolve => server.listen(3198, "127.0.0.1", resolve));
  try {
    const id = uid();
    await page.goto("/register");
    await page.getByLabel("Nome completo").fill(`Teste conexão ${id}`);
    await page.getByLabel("E-mail").fill(`datajud-conexao-${id}@example.test`);
    await page.getByLabel("Senha", { exact: true }).fill(password);
    await page.getByRole("button", { name: "Criar conta", exact: true }).click();
    await completeWelcomeOnboarding(page, `Conexão ${id}`);
    await expect(page.getByRole("heading", { name: /Bom dia/ })).toBeVisible();
    await page.goto("/integracoes");
    await page.getByRole("button", { name: "Testar DataJud", exact: true }).click();
    await expect(page.getByText(/O DataJud está indisponível.*HTTP 503/)).toBeVisible();
    await expect(page.getByText(/Último teste:.*serviço indisponível/)).toBeVisible();
    await expect(page.getByText(/ref\./)).toHaveCount(0);
    expect(authorization).toMatch(/^APIKey \S+$/);
    await page.reload();
    await expect(page.getByText(/Último teste:.*serviço indisponível/)).toBeVisible();
    status = 200; body = { hits: { hits: [] }, timed_out: true };
    await page.getByRole("button", { name: "Testar DataJud", exact: true }).click();
    await expect(page.getByText(/O DataJud retornou dados incompletos/)).toBeVisible();
    body = { hits: { hits: [] } };
    await page.getByRole("button", { name: "Testar DataJud", exact: true }).click();
    await expect(page.getByText("Conexão DataJud validada: autenticação aceita pelo CNJ.", { exact: true })).toBeVisible();
    await expect(page.getByText(/Último teste:.*autenticação aceita/)).toBeVisible();
    await page.reload();
    await expect(page.getByText(/Último teste:.*autenticação aceita/)).toBeVisible();
  } finally { await new Promise<void>(resolve => server.close(() => resolve())); }
});

test("DataJud no processo: o clique não prende a tela, a falha aparece em português e o resultado chega sozinho", async ({ page }) => {
  const http = await import("node:http");
  const { computeCnjCheck } = await import("../../lib/validation/br-documents");
  const p = { sequence: "0004321", year: "2024", segment: "8", court: "26", origin: "0001" };
  let status = 401;
  const hit = (grau: string, nome: string, dataHora: string) => ({ _source: { grau, classe: { nome: "Procedimento Comum" }, orgaoJulgador: { nome: `Órgão ${grau}` }, movimentos: [{ codigo: 1, nome, dataHora }] } });
  const server = http.createServer((req, res) => {
    req.resume();
    req.on("end", () => setTimeout(() => { res.writeHead(status, { "content-type": "application/json" }); res.end(JSON.stringify({ hits: { hits: [hit("G1", "Distribuição", "2024-01-01T00:00:00Z"), hit("G2", "Acórdão", "2024-06-01T00:00:00Z")] } })); }, 1_500));
  });
  await new Promise<void>((resolve) => server.listen(3198, "127.0.0.1", resolve));
  try {
    const id = uid();
    await page.goto("/register");
    await page.getByLabel("Nome completo").fill(`Painel dj${id}`);
    await page.getByLabel("E-mail").fill(`painel-dj-${id}@example.test`);
    await page.getByLabel("Senha", { exact: true }).fill(password);
    await page.getByRole("button", { name: "Criar conta", exact: true }).click();
    await completeWelcomeOnboarding(page, `Painel ${id}`);
    await expect(page.getByRole("heading", { name: /Bom dia|Boa tarde|Boa noite/ })).toBeVisible();
    await page.goto("/processos/novo");
    await page.getByLabel("Título do caso ou processo").fill(`Caso painel ${id}`);
    await page.locator("select", { has: page.locator("option", { hasText: "Processo judicial" }) }).selectOption({ label: "Processo judicial" });
    await page.getByLabel("Número CNJ").fill(`${p.sequence}-${computeCnjCheck(p)}.2024.8.26.0001`);
    await page.getByRole("button", { name: "Cadastrar caso ou processo" }).click();
    const panel = page.getByTestId("datajud-status");
    await expect(panel).toContainText("ainda sem consulta concluída");
    await page.getByRole("button", { name: "Consultar DataJud" }).click();
    await expect(panel).toContainText("consultando em segundo plano");
    await expect(panel).toContainText(/A última consulta ao DataJud falhou.*recusou a chave/, { timeout: 20_000 });
    status = 200;
    await page.getByRole("button", { name: "Consultar DataJud" }).click();
    await expect(panel).toContainText("atualizado em", { timeout: 20_000 });
    await expect(panel).toContainText("2º grau");
    await expect(panel).not.toContainText("falhou");
    await page.screenshot({ path: "test-results/datajud-painel.png" });
  } finally {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});
