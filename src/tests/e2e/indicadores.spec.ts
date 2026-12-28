import { expect, test } from "@playwright/test";
import { completeWelcomeOnboarding } from "./support/welcome";

const password = "SenhaForte123";
const uid = () => Math.random().toString(36).slice(2, 8);

test("indicadores e central de alertas: abrem para o dono, abas navegam e o escritório novo mostra tudo zerado (sem número inventado)", async ({ page }) => {
  const id = uid();
  await page.goto("/register");
  await page.getByLabel("Nome completo").fill(`Dona ind${id}`);
  await page.getByLabel("E-mail").fill(`dona-ind-${id}@example.test`);
  await page.getByLabel("Senha", { exact: true }).fill(password);
  await page.getByRole("button", { name: "Criar conta" }).click();
  await completeWelcomeOnboarding(page, `Banca ind ${id}`);
  await expect(page.getByRole("heading", { name: /Bom dia|Boa tarde|Boa noite/ })).toBeVisible();

  // Menu lateral leva às duas páginas.
  await page.getByRole("button", { name: "Administração & Gestão", exact: true }).click();
  await page.getByRole("link", { name: "Indicadores" }).first().click();
  await expect(page.getByTestId("indicators-page")).toBeVisible();
  await expect(page.getByTestId("ind-overdue-tasks")).toContainText("0");
  await expect(page.getByTestId("ind-overdue-receivable")).toContainText("0");
  await expect(page.getByTestId("ind-movement")).toBeVisible();
  await expect(page.getByTestId("ind-evolution").locator("> div")).toHaveCount(12);
  await expect(page.getByText("Nenhum processo ativo com cliente vinculado.")).toBeVisible();

  // o sino leva à Central, na aba "Para mim"
  await page.getByRole("link", { name: /^Notificações/ }).click();
  await expect(page.getByTestId("alerts-page")).toBeVisible();
  await expect(page.getByRole("navigation", { name: "Seções" }).getByRole("link", { name: /^Publicações/ })).toHaveCount(0);
  await page.getByRole("navigation", { name: "Seções" }).getByRole("link", { name: /^Prazos/ }).click();
  await expect(page.getByTestId("alerts-empty")).toContainText("Nenhum prazo vencido");
  await page.getByRole("navigation", { name: "Seções" }).getByRole("link", { name: /^Tarefas/ }).click();
  await expect(page).toHaveURL(/aba=tarefas/);
  await expect(page.getByTestId("alerts-empty")).toContainText("Nenhuma tarefa atrasada");
  await page.getByRole("navigation", { name: "Seções" }).getByRole("link", { name: /^Financeiro/ }).click();
  await expect(page.getByTestId("alerts-empty")).toContainText("Nenhum lançamento vencido");
  // Aba inexistente cai na primeira permitida, sem erro.
  await page.goto("/alertas?aba=naoexiste");
  await expect(page.getByTestId("alerts-empty")).toContainText("Nenhum prazo vencido");
});
