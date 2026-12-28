import { expect, test } from "@playwright/test";
import { Client } from "pg";
import { completeWelcomeOnboarding } from "./support/welcome";

const DB = process.env.TEST_DATABASE_URL ?? "postgresql://legalos:legalos_dev@localhost:5432/legalos_test";

test("Assinaturas: registra o envio, conta o tempo, alerta quando passa do prazo e some ao assinar", async ({ page }) => {
  const id = crypto.randomUUID().slice(0, 8);
  const email = `assina-${id}@example.test`;
  await page.goto("/register");
  await page.getByLabel("Nome completo").fill("Pessoa Assina");
  await page.getByLabel("E-mail").fill(email);
  await page.getByLabel("Senha", { exact: true }).fill("SenhaForte123");
  await page.getByRole("button", { name: "Criar conta", exact: true }).click();
  await completeWelcomeOnboarding(page, `Escritório Assina ${id}`);
  await expect(page.getByRole("heading", { name: /Bom dia|Boa tarde|Boa noite/ })).toBeVisible();

  // cliente para vincular
  await page.goto("/clientes/novo");
  await page.getByLabel("Nome completo").fill(`Maria Assina ${id}`);
  await page.getByRole("button", { name: "Salvar cliente" }).click();
  await expect(page.getByRole("heading", { name: `Maria Assina ${id}` })).toBeVisible();
  const clientUrl = page.url();

  // painel na pasta do cliente: registrar o envio da procuração
  await page.goto(`${clientUrl}?aba=documentos`);
  const panel = page.getByTestId("signatures-panel");
  await expect(panel).toBeVisible();
  await panel.locator("summary", { hasText: "Registrar envio para assinatura" }).click();
  await panel.getByLabel("Documento", { exact: true }).fill(`Procuração ad judicia ${id}`);
  await panel.getByLabel("Cobrar se não assinar em").selectOption("24");
  await panel.getByRole("button", { name: "Registrar envio para assinatura" }).click();
  await expect(panel.getByTestId("signature-row")).toHaveCount(1);
  await expect(panel.getByTestId("signature-elapsed")).toContainText(/Enviado em .*\(agora há pouco|há \d+ min/);
  await expect(panel.getByTestId("signature-row")).toHaveAttribute("data-tone", "ok");

  // ainda dentro do prazo: nada no alerta
  await page.goto("/alertas?aba=assinaturas");
  await expect(page.getByText("Nenhum documento esperando assinatura além do prazo de cobrança.")).toBeVisible();

  // passa do prazo (30 h depois do envio): aparece no alerta e na página, marcado como atrasado
  const db = new Client({ connectionString: DB });
  await db.connect();
  try {
    const r = await db.query(`UPDATE signature_requests SET sent_at = now() - interval '30 hours' WHERE title = $1`, [`Procuração ad judicia ${id}`]);
    expect(r.rowCount).toBe(1);
  } finally {
    await db.end();
  }
  await page.goto("/alertas?aba=assinaturas");
  await expect(page.getByText(`não assinado: Procuração ad judicia ${id}`)).toBeVisible();
  await expect(page.getByText("enviado há 30 h")).toBeVisible();

  await page.goto("/assinaturas?status=overdue");
  const row = page.getByTestId("signature-row");
  await expect(row).toHaveCount(1);
  await expect(row).toHaveAttribute("data-tone", "late");
  await expect(page.getByTestId("sig-count-overdue")).toHaveText("1");
  await expect(row.getByTestId("signature-elapsed")).toContainText("há 30 h");

  // cobrei de novo: reinicia o prazo e sai do alerta; marcar assinada encerra
  await row.getByRole("button", { name: "Cobrei de novo" }).click();
  await expect(page.getByTestId("signature-row")).toHaveCount(0); // sai da lista de atrasadas: espera a ação terminar antes de sair da página
  await page.goto("/alertas?aba=assinaturas");
  await expect(page.getByText("Nenhum documento esperando assinatura além do prazo de cobrança.")).toBeVisible();
  await page.goto("/assinaturas");
  await page.getByRole("button", { name: "Marcar como assinada" }).click();
  await page.getByRole("button", { name: "Confirmar assinada" }).click();
  await expect(page.getByTestId("sig-count-pending")).toHaveText("0");
  await page.goto("/assinaturas?status=signed");
  await expect(page.getByTestId("signature-row")).toHaveAttribute("data-status", "SIGNED");
  await expect(page.getByTestId("sig-count-signed")).toHaveText("1");

  // Assinaturas é uma aba de Documentos
  await page.goto("/documentos");
  await page.getByRole("navigation", { name: "Documentos e assinaturas" }).getByRole("link", { name: "Assinaturas", exact: true }).click();
  await expect(page).toHaveURL(/\/assinaturas$/);
});
