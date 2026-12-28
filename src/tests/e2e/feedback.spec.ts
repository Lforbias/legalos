import { expect, test, type Page } from "@playwright/test";
import { Client } from "pg";
import { totpCode, totpStep } from "../../lib/security/totp";
import { completeWelcomeOnboarding } from "./support/welcome";

const password = "SenhaForte123";
const uid = () => Math.random().toString(36).slice(2, 8);
const DB = process.env.TEST_DATABASE_URL ?? "postgresql://legalos:legalos_dev@localhost:5432/legalos_test";
const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(64, 1)]);

async function signUp(page: Page, label: string) {
  const id = uid();
  const email = `${label}-${id}@example.test`;
  await page.goto("/register");
  await page.getByLabel("Nome completo").fill(`Pessoa ${label}${id}`);
  await page.getByLabel("E-mail").fill(email);
  await page.getByLabel("Senha", { exact: true }).fill(password);
  await page.getByRole("button", { name: "Criar conta" }).click();
  await completeWelcomeOnboarding(page, `Banca ${label} ${id}`);
  await expect(page.getByRole("heading", { name: /Bom dia|Boa tarde|Boa noite/ })).toBeVisible();
  return { id, email };
}

test("reportar problema: o escritório envia pelo botão flutuante e a plataforma trata em /admin/reportes", async ({ page, browser }) => {
  const office = await browser.newPage();
  const { id } = await signUp(office, "fb-escritorio");
  const description = `Não consigo salvar o prazo ${id}`;

  await office.goto("/prazos");
  await office.getByTestId("feedback-button").click();
  const dialog = office.getByTestId("feedback-dialog");
  await expect(dialog.getByRole("heading", { name: "Reportar problema ou sugerir melhoria" })).toBeVisible();
  await dialog.getByLabel("O que aconteceu?").fill(description);
  await dialog.getByLabel("Anexo do reporte (opcional)").setInputFiles({ name: "captura.png", mimeType: "image/png", buffer: PNG });
  await expect(dialog.getByTestId("feedback-file-name")).toHaveText("captura.png");
  await dialog.getByTestId("feedback-submit").click();
  await expect(dialog.getByTestId("feedback-sent")).toBeVisible();

  // a equipe da plataforma (super-admin com 2FA) vê e resolve
  const { email } = await signUp(page, "fb-admin");
  const c = new Client({ connectionString: DB });
  await c.connect();
  await c.query("INSERT INTO platform_admins (user_id) SELECT id FROM users WHERE email = $1 ON CONFLICT DO NOTHING", [email]);
  await c.end();
  await page.goto("/conta");
  await page.getByRole("button", { name: "Ativar verificação em duas etapas" }).click();
  const secret = (await page.getByTestId("mfa-secret").textContent())!.trim();
  await page.getByLabel("Código de 6 dígitos").fill(totpCode(secret, totpStep()));
  await page.getByRole("button", { name: "Ativar", exact: true }).click();
  await page.getByRole("button", { name: "Já guardei os códigos" }).click();

  await page.goto(`/admin/reportes?q=${encodeURIComponent(description)}`);
  const row = page.getByTestId("feedback-row").filter({ hasText: description });
  await expect(row).toContainText(`Banca fb-escritorio ${id}`);
  await expect(row).toContainText("/prazos");
  await expect(row.getByRole("link", { name: "captura.png" })).toBeVisible();
  await row.getByTestId("feedback-status-select").selectOption("IN_PROGRESS");
  await row.getByTestId("feedback-status-save").click();
  await expect(row.getByText("Salvo.")).toBeVisible();
  // resolvido sai da lista padrão (abertos e em andamento)
  await row.getByTestId("feedback-status-select").selectOption("RESOLVED");
  await row.getByTestId("feedback-status-save").click();
  await expect(page.getByTestId("feedback-row").filter({ hasText: description })).toHaveCount(0);
  await page.goto(`/admin/reportes?status=RESOLVED&q=${encodeURIComponent(description)}`);
  await expect(page.getByTestId("feedback-row").filter({ hasText: description })).toContainText("Resolvido");

  // quem não é da plataforma não vê a lista
  expect((await office.goto("/admin/reportes"))?.status()).toBe(404);
});
