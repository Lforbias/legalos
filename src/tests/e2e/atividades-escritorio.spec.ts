import { expect, test, type Page } from "@playwright/test";
import { completeWelcomeOnboarding } from "./support/welcome";

const uid = () => Math.random().toString(36).slice(2, 8);

async function signUp(page: Page, label: string) {
  const id = uid();
  await page.goto("/register");
  await page.getByLabel("Nome completo").fill(`Dona ${label}${id}`);
  await page.getByLabel("E-mail").fill(`dona-${label}-${id}@example.test`);
  await page.getByLabel("Senha", { exact: true }).fill("SenhaForte123");
  await page.getByRole("button", { name: "Criar conta" }).click();
  await completeWelcomeOnboarding(page, `Banca ${label} ${id}`);
  await expect(page.getByRole("heading", { name: /Bom dia|Boa tarde|Boa noite/ })).toBeVisible();
  return id;
}

test("painel Atividades do escritório mostra o que a equipe fez e não vaza para outro escritório", async ({ page, browser }) => {
  const id = await signUp(page, "a");
  await page.goto("/tarefas/nova");
  await page.getByLabel("Título", { exact: true }).fill(`Revisar acordo ${id}`);
  await page.getByRole("button", { name: "Salvar tarefa" }).click();
  await expect(page.getByRole("heading", { name: `Revisar acordo ${id}` })).toBeVisible();
  const taskUrl = page.url();

  // recolhido por padrão; abre, lista e recorda a preferência após recarregar
  await page.goto("/dashboard");
  await expect(page.getByTestId("office-activity-panel")).toHaveCount(0);
  await page.getByTestId("office-activity-toggle").click();
  const panel = page.getByTestId("office-activity-panel");
  const item = panel.getByRole("link", { name: new RegExp(`criou a tarefa Revisar acordo ${id}`) });
  await expect(item).toBeVisible();
  await expect(item).toHaveAttribute("href", new URL(taskUrl).pathname);
  await expect(item).toContainText(`Dona a${id}`);
  await page.reload();
  await expect(page.getByTestId("office-activity-panel")).toBeVisible();
  await page.getByRole("button", { name: "Recolher atividades do escritório" }).click();
  await expect(page.getByTestId("office-activity-panel")).toHaveCount(0);

  // outro escritório (outra conta): não vê nada do primeiro
  const ctx2 = await browser.newContext();
  const page2 = await ctx2.newPage();
  const id2 = await signUp(page2, "b");
  await page2.goto("/dashboard");
  await page2.getByTestId("office-activity-toggle").click();
  const panel2 = page2.getByTestId("office-activity-panel");
  await expect(panel2).toBeVisible();
  await expect(panel2.getByText("Carregando…")).toHaveCount(0);
  await expect(panel2).not.toContainText(`Revisar acordo ${id}`);
  await expect(panel2).not.toContainText(`Dona a${id}`);
  expect(id2).not.toBe(id);
  const res = await page2.request.get("/api/atividades-escritorio");
  expect(JSON.stringify(await res.json())).not.toContain(id);
  await ctx2.close();
});
