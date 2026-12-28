import { expect, test } from "@playwright/test";
import { completeWelcomeOnboarding } from "./support/welcome";

const password = "SenhaForte123";
const uid = () => Math.random().toString(36).slice(2, 8);

test("IA sem chave configurada: avisa com clareza, não simula resposta e está no menu e no processo", async ({ page }) => {
  const id = uid();
  await page.goto("/register");
  await page.getByLabel("Nome completo").fill(`Dona ia${id}`);
  await page.getByLabel("E-mail").fill(`dona-ia-${id}@example.test`);
  await page.getByLabel("Senha", { exact: true }).fill(password);
  await page.getByRole("button", { name: "Criar conta" }).click();
  await completeWelcomeOnboarding(page, `Banca ia ${id}`);
  await expect(page.getByRole("heading", { name: /Bom dia|Boa tarde|Boa noite/ })).toBeVisible();

  await page.goto("/processos/novo");
  await page.getByLabel("Título do caso ou processo").fill(`Caso IA ${id}`);
  await page.getByRole("button", { name: "Salvar caso ou processo" }).click();
  await expect(page.getByRole("heading", { name: `Caso IA ${id}` })).toBeVisible();
  await page.getByRole("button", { name: "Ações", exact: true }).click();
  await page.getByRole("link", { name: "Perguntar à IA", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Inteligência artificial" })).toBeVisible();
  await expect(page.getByText(/A IA ainda não está disponível neste escritório/).first()).toBeVisible();
  await expect(page.getByRole("button", { name: "Perguntar" })).toHaveCount(0);
  await expect(page.getByTestId("ai-usage")).toContainText("0 de 500.000 tokens");
  await expect(page.getByText(/não ficam gravadas|não fica gravada|A pergunta e a resposta não ficam gravadas/)).toBeVisible();

  const nav = page.getByRole("navigation", { name: "Navegação Evolution" });
  await nav.getByRole("link", { name: "Assistente", exact: true }).click();
  await page.getByRole("link", { name: "Perguntar sobre um processo" }).click();
  await expect(page.getByRole("heading", { name: "Inteligência artificial" })).toBeVisible();
});
