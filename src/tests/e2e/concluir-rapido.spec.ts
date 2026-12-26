import { expect, test } from "@playwright/test";
import { completeWelcomeOnboarding } from "./support/welcome";

test("agenda: concluir com um clique e desfazer, sem abrir o item", async ({ page }) => {
  const id = Math.random().toString(36).slice(2, 8);
  await page.goto("/register");
  await page.getByLabel("Nome completo").fill(`Dona Q${id}`);
  await page.getByLabel("E-mail").fill(`dona-q-${id}@example.test`);
  await page.getByLabel("Senha", { exact: true }).fill("SenhaForte123");
  await page.getByRole("button", { name: "Criar conta" }).click();
  await completeWelcomeOnboarding(page, `Banca Q ${id}`);
  await expect(page.getByRole("heading", { name: /Bom dia|Boa/ })).toBeVisible();

  await page.goto("/tarefas/nova");
  await page.getByLabel("Título", { exact: true }).fill(`Ligar ${id}`);
  await page.getByLabel("Vencimento", { exact: true }).fill("2024-01-10");
  await page.getByRole("button", { name: "Criar tarefa", exact: true }).click();
  await expect(page.getByRole("heading", { name: `Ligar ${id}` })).toBeVisible();

  await page.goto("/tarefas");
  await expect(page.getByLabel("Resumo do período")).toContainText("1 atrasado(s)");
  // atrasados começam recolhidos
  await page.getByTestId("agenda-late").locator("summary").click();
  await page.getByRole("button", { name: `Concluir: Ligar ${id}` }).click();
  await expect(page.getByTestId("agenda-row")).toHaveCount(0);
  await page.getByTestId("quick-complete-toast").getByRole("button", { name: "Desfazer" }).click();
  await expect(page.getByTestId("agenda-row")).toHaveCount(1);
  await expect(page).toHaveURL(/\/agenda/);
  if (process.env.TELA) await page.screenshot({ path: process.env.TELA, fullPage: true });

  const atrasados = page.getByTestId("agenda-late");
  if (!(await page.getByTestId("agenda-row").isVisible())) await atrasados.locator("summary").click();
  await page.getByTestId("agenda-row").click();
  await page.getByRole("button", { name: "Concluir", exact: true }).click();
  await expect(page.getByText(/Concluída em/)).toBeVisible();
});
