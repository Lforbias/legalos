import { expect, test, type Page } from "@playwright/test";
import { completeWelcomeOnboarding } from "./support/welcome";

const password = "SenhaForte123";
const uid = () => Math.random().toString(36).slice(2, 8);

async function signUpWithOffice(page: Page, label: string) {
  const id = uid();
  await page.goto("/register");
  await page.getByLabel("Nome completo").fill(`Dona ${label}${id}`);
  await page.getByLabel("E-mail").fill(`dona-${label}-${id}@example.test`);
  await page.getByLabel("Senha", { exact: true }).fill(password);
  await page.getByRole("button", { name: "Criar conta" }).click();
  await completeWelcomeOnboarding(page, `Banca ${label} ${id}`);
  await expect(page.getByRole("heading", { name: /Bom dia|Boa tarde|Boa noite/ })).toBeVisible();
  return id;
}

test("lead do CRM vira caso pré-processual, muda de etapa e vira processo judicial", async ({ page }) => {
  const id = await signUpWithOffice(page, "pre");
  const leadName = `Lead pré ${id}`;
  const caseTitle = `Cobrança indevida ${id}`;

  await page.goto("/crm/novo");
  await page.getByLabel("Nome", { exact: true }).fill(leadName);
  await page.getByRole("button", { name: "Salvar oportunidade" }).click();
  await expect(page.getByRole("heading", { name: leadName })).toBeVisible();

  // converter já abrindo o caso pré-processual
  await page.getByLabel("Abrir caso pré-processual").check();
  await page.getByLabel("Título do caso").fill(caseTitle);
  await page.getByLabel("Área jurídica").selectOption("Consumidor");
  await page.getByRole("button", { name: "Converter e abrir caso" }).click();
  await page.waitForURL(/\/processos\/[0-9a-f-]{36}/);
  const caseUrl = page.url();
  await expect(page.getByRole("heading", { name: caseTitle })).toBeVisible();
  await expect(page.getByText("Pré-processual", { exact: true })).toBeVisible();
  await expect(page.getByText("Entender o problema e decidir se há caso.")).toBeVisible();
  await expect(page.locator('a[href^="/crm/"]', { hasText: leadName })).toBeVisible();

  // etapa
  await page.getByLabel("Mudar etapa").selectOption("NOTIFICACAO");
  await expect(page.getByText("Notificação enviada; aguardando resposta.")).toBeVisible();

  // lista de processos mostra a etapa
  await page.goto("/processos?natureza=CASE");
  await expect(page.getByText(/Caso \(pré-processual\) · Notificação extrajudicial/).first()).toBeVisible();

  // o lead mostra o caso nascido dele
  await page.goto("/crm");
  await page.getByRole("link", { name: leadName }).first().click();
  await expect(page.getByRole("link", { name: caseTitle })).toBeVisible();

  // vira ação: converter em processo judicial
  await page.goto(caseUrl);
  await page.getByRole("button", { name: "Virou ação: converter em processo judicial" }).click();
  await page.getByLabel("Número CNJ").fill("123");
  await page.getByRole("button", { name: "Converter em processo" }).click();
  await expect(page.getByText(/Número CNJ inválido/)).toBeVisible();
  await page.getByLabel("Número CNJ").fill("0000001-68.2026.8.26.0100");
  await page.getByLabel("Tribunal / órgão").fill("TJSP");
  await page.getByRole("button", { name: "Converter em processo" }).click();
  await expect(page.getByText("Nº 0000001-68.2026.8.26.0100")).toBeVisible();
  await expect(page.getByText("Pré-processual", { exact: true })).toHaveCount(0);
  await expect(page.getByText(/Pré-processual convertido em processo judicial em/)).toBeVisible();
});
