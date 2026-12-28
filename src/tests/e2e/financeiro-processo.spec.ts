import { randomUUID } from "node:crypto";
import { Client } from "pg";
import { expect, test } from "@playwright/test";
import { completeWelcomeOnboarding, testDatabaseUrl } from "./support/welcome";

test("Financeiro: no lançamento, o Processo mostra só os do cliente escolhido e tem busca", async ({ page }) => {
  const id = Math.random().toString(36).slice(2, 8);
  const email = `dona-fp-${id}@example.test`;
  await page.goto("/register");
  await page.getByLabel("Nome completo").fill(`Dona fp${id}`);
  await page.getByLabel("E-mail").fill(email);
  await page.getByLabel("Senha", { exact: true }).fill("SenhaForte123");
  await page.getByRole("button", { name: "Criar conta" }).click();
  await completeWelcomeOnboarding(page, `Banca fp ${id}`);

  // Cliente com 2 processos; outra pessoa com 1.
  const db = new Client({ connectionString: testDatabaseUrl() });
  await db.connect();
  try {
    const org = (await db.query(`SELECT m.organization_id AS id FROM memberships m JOIN users u ON u.id = m.user_id WHERE u.email = $1`, [email])).rows[0].id as string;
    const client = async (name: string) => (await db.query(`INSERT INTO clients (id, organization_id, name, type, updated_at) VALUES ($1, $2, $3, 'PERSON', now()) RETURNING id`, [randomUUID(), org, name])).rows[0].id as string;
    const kase = async (title: string, number: string, clientId: string) => {
      const c = (await db.query(`INSERT INTO cases (id, organization_id, title, number, updated_at) VALUES ($1, $2, $3, $4, now()) RETURNING id`, [randomUUID(), org, title, number])).rows[0].id as string;
      await db.query(`INSERT INTO case_parties (id, organization_id, case_id, client_id, role, name, is_our_client) VALUES ($1, $2, $3, $4, 'PLAINTIFF', 'Parte', true)`, [randomUUID(), org, c, clientId]);
    };
    const luiz = await client(`LUIZ BERNARDES ${id}`);
    const outra = await client(`OUTRA PESSOA ${id}`);
    await kase(`Revisional ${id}`, "0001234-56.2024.8.26.0100", luiz);
    await kase(`Cobrança ${id}`, "5005555-11.2025.4.03.6100", luiz);
    await kase(`Inventário ${id}`, "0007777-77.2022.8.26.0001", outra);
  } finally {
    await db.end();
  }

  await page.goto("/financeiro/lancamentos/novo");
  await page.getByRole("textbox", { name: "Cliente", exact: true }).fill(`LUIZ BERNARDES ${id}`);
  await page.getByRole("button", { name: `LUIZ BERNARDES ${id} PF`, exact: true }).click();

  // Ao abrir: só os 2 processos do cliente.
  await page.getByRole("textbox", { name: "Processo" }).click();
  const list = page.getByRole("listbox", { name: "Processos" });
  await expect(list.getByRole("option")).toHaveCount(2);
  await expect(list.getByText(`Revisional ${id}`)).toBeVisible();
  await expect(list.getByText(`Inventário ${id}`)).toHaveCount(0);
  await page.screenshot({ path: "test-results/financeiro-processo.png" });

  // Busca pelo número sem pontuação.
  await page.getByRole("textbox", { name: "Processo" }).fill("50055551120254036100");
  await expect(list.getByRole("option")).toHaveCount(1);
  await list.getByText(`Cobrança ${id}`).click();
  await expect(page.getByText(`Cobrança ${id} (5005555-11.2025.4.03.6100)`)).toBeVisible();

  await page.getByLabel("Descrição").fill(`Honorários ${id}`);
  await page.getByLabel(/Valor/).fill("1.250,00");
  await page.getByRole("button", { name: "Salvar lançamento" }).click();
  await expect(page.getByText(`Cobrança ${id}`).first()).toBeVisible();
});
