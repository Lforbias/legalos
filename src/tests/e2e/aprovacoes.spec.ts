import { expect, test, type Page } from "@playwright/test";
import { Client } from "pg";
import { randomUUID } from "node:crypto";
import { totpCode, totpStep } from "../../lib/security/totp";
import { completeWelcomeOnboarding } from "./support/welcome";

const password = "SenhaForte123";
const uid = () => Math.random().toString(36).slice(2, 8);
const DB = process.env.TEST_DATABASE_URL ?? "postgresql://legalos:legalos_dev@localhost:5432/legalos_test";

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

test("aprovações: o administrador aprova e recusa em /admin/aprovacoes", async ({ page, browser }) => {
  const { email, id } = await signUp(page, "ap-admin");
  const c = new Client({ connectionString: DB });
  await c.connect();
  await c.query("INSERT INTO platform_admins (user_id) SELECT id FROM users WHERE email = $1 ON CONFLICT DO NOTHING", [email]);
  for (const n of ["um", "dois"]) {
    await c.query("INSERT INTO change_proposals (id, title, summary, area, updated_at) VALUES ($1, $2, $3, 'UX', now())", [randomUUID(), `Mudança ${n} ${id}`, "Ajustar o filtro de prazos no celular."]);
  }
  await c.end();
  await page.goto("/conta");
  await page.getByRole("button", { name: "Ativar verificação em duas etapas" }).click();
  const secret = (await page.getByTestId("mfa-secret").textContent())!.trim();
  await page.getByLabel("Código de 6 dígitos").fill(totpCode(secret, totpStep()));
  await page.getByRole("button", { name: "Ativar", exact: true }).click();
  await page.getByRole("button", { name: "Já guardei os códigos" }).click();

  await page.goto("/admin/aprovacoes");
  const um = page.getByTestId("proposal-row").filter({ hasText: `Mudança um ${id}` });
  const dois = page.getByTestId("proposal-row").filter({ hasText: `Mudança dois ${id}` });
  await expect(um).toBeVisible();
  if (process.env.SHOT_DIR) await page.screenshot({ path: process.env.SHOT_DIR + "/aprovacoes-desktop.png", fullPage: true });
  await page.setViewportSize({ width: 375, height: 812 });
  if (process.env.SHOT_DIR) await page.screenshot({ path: process.env.SHOT_DIR + "/aprovacoes-celular.png", fullPage: true });
  await um.getByLabel("Como desfazer se der errado (obrigatório para aprovar)").fill("Voltar a versão anterior.");
  await um.getByTestId("proposal-approve").click();
  await expect(um).toHaveCount(0);
  await dois.getByTestId("proposal-reject").click();
  await expect(dois).toHaveCount(0);
  const history = page.getByRole("list", { name: "Histórico de propostas" });
  await expect(history).toContainText("Aprovada, na fila");
  await expect(history).toContainText("Recusada");

  const office = await browser.newPage();
  await signUp(office, "ap-escritorio");
  expect((await office.goto("/admin/aprovacoes"))?.status()).toBe(404);
});
