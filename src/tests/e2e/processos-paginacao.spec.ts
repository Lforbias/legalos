import { expect, test } from "@playwright/test";
import { Client } from "pg";
import { completeWelcomeOnboarding } from "./support/welcome";

const DB = process.env.TEST_DATABASE_URL ?? "postgresql://legalos:legalos_dev@localhost:5432/legalos_test";

test("processos: paginação com números, pulo, tamanho, filtros na URL e página fora do intervalo", async ({ page }) => {
  test.setTimeout(120_000);
  const id = Math.random().toString(36).slice(2, 8);
  const email = `pagina-${id}@example.test`;
  await page.goto("/register");
  await page.getByLabel("Nome completo").fill(`Dona pagina ${id}`);
  await page.getByLabel("E-mail").fill(email);
  await page.getByLabel("Senha", { exact: true }).fill("SenhaForte123");
  await page.getByRole("button", { name: "Criar conta" }).click();
  await completeWelcomeOnboarding(page, `Banca pagina ${id}`);
  await expect(page.getByRole("heading", { name: /Bom dia|Boa tarde|Boa noite/ })).toBeVisible();

  const db = new Client({ connectionString: DB });
  await db.connect();
  try {
    // 45 processos: 15 "Alfa" e 30 "Beta"; o mais recente é o de índice 0
    await db.query(
      `INSERT INTO cases (id, organization_id, title, status, updated_at, created_at)
       SELECT gen_random_uuid(), m.organization_id, (CASE WHEN g % 3 = 0 THEN 'Alfa ' ELSE 'Beta ' END) || lpad(g::text, 2, '0') || ' ${id}', 'ACTIVE', now() - (g || ' minutes')::interval, now()
       FROM generate_series(0, 44) g, memberships m JOIN users u ON u.id = m.user_id WHERE u.email = $1`,
      [email],
    );

    await page.goto("/processos");
    const summary = page.getByTestId("pagination-summary");
    await expect(summary).toContainText("1–20 de 45 processos");
    await expect(summary).toContainText("página 1 de 3");
    await expect(page.locator("tbody tr")).toHaveCount(20);
    await expect(page.getByRole("link", { name: "Anterior" })).toHaveCount(0);

    // número de página
    await page.getByRole("link", { name: "Ir para a página 3" }).click();
    await expect(page).toHaveURL(/pagina=3/);
    await expect(page.locator("tbody tr")).toHaveCount(5);
    await expect(summary).toContainText("41–45 de 45");
    await expect(page.getByRole("link", { name: "Próxima" })).toHaveCount(0);
    await page.getByRole("link", { name: "Anterior" }).click();
    await expect(page).toHaveURL(/pagina=2/);
    await expect(page.locator("[aria-current=page]").filter({ hasText: /^2$/ })).toBeVisible();

    // pular para a página
    await page.locator("#pagina-ir").fill("3");
    await page.getByRole("button", { name: "Ir", exact: true }).click();
    await expect(page).toHaveURL(/pagina=3/);

    // tamanho da página: volta para a 1 e mantém na URL
    await page.locator("#pagina-tamanho").selectOption("10");
    await page.getByRole("button", { name: "Aplicar" }).click();
    await expect(page).toHaveURL(/tamanho=10/);
    await expect(page).not.toHaveURL(/pagina=/);
    await expect(page.locator("tbody tr")).toHaveCount(10);
    await expect(summary).toContainText("página 1 de 5");

    // busca + paginação: os filtros ficam nos links e no pulo
    await page.getByLabel("Buscar por número, título ou parte").fill(`Alfa`);
    await page.getByRole("button", { name: "Filtrar" }).click();
    await expect(page).toHaveURL(/q=Alfa/);
    await expect(page).toHaveURL(/tamanho=10/);
    await expect(summary).toContainText("1–10 de 15");
    await page.getByRole("link", { name: "Próxima" }).click();
    await expect(page).toHaveURL(/q=Alfa/);
    await expect(page).toHaveURL(/pagina=2/);
    await expect(page.locator("tbody tr")).toHaveCount(5);
    await page.locator("#pagina-ir").fill("1");
    await page.getByRole("button", { name: "Ir", exact: true }).click();
    await expect(page).toHaveURL(/q=Alfa/);
    await expect(summary).toContainText("1–10 de 15");

    // página fora do intervalo: mostra a última, não uma lista vazia
    await page.goto("/processos?q=Alfa&tamanho=10&pagina=99");
    await expect(page.locator("tbody tr")).toHaveCount(5);
    await expect(summary).toContainText("11–15 de 15");
    await expect(summary).toContainText("página 2 de 2");
    await page.goto("/processos?pagina=abc");
    await expect(summary).toContainText("página 1 de 3");

    // sem resultados: estado vazio, sem paginação
    await page.goto("/processos?q=zzzinexistente");
    await expect(page.getByText("Nenhum processo encontrado com esses filtros.")).toBeVisible();
    await expect(page.getByTestId("pagination")).toHaveCount(0);
  } finally {
    await db.query(`DELETE FROM cases WHERE title LIKE '% ${id}'`);
    await db.end();
  }
});
