import { randomUUID } from "node:crypto";
import { Client } from "pg";
import { expect, test } from "@playwright/test";
import { dueFactor, lineFromBarcode, mod11Barcode } from "../../lib/boleto/febraban";
import { completeWelcomeOnboarding, testDatabaseUrl } from "./support/welcome";

/** Telas do boleto Itaú com Pix. O Itaú não é chamado: o boleto já registrado é gravado direto no banco. */
test("Boleto Itaú com Pix: configuração, lançamento com linha digitável e boleto para imprimir", async ({ page }) => {
  const id = Math.random().toString(36).slice(2, 8);
  const email = `dona-bol-${id}@example.test`;
  await page.goto("/register");
  await page.getByLabel("Nome completo").fill(`Dona bol${id}`);
  await page.getByLabel("E-mail").fill(email);
  await page.getByLabel("Senha", { exact: true }).fill("SenhaForte123");
  await page.getByRole("button", { name: "Criar conta" }).click();
  await completeWelcomeOnboarding(page, `Banca bol ${id}`);

  const due = new Date(Date.now() + 10 * 86_400_000).toISOString().slice(0, 10);
  const no = `3419${dueFactor(due)}${"125000".padStart(10, "0")}1090000004201500123456000`;
  const line = lineFromBarcode(`${no.slice(0, 4)}${mod11Barcode(no)}${no.slice(4)}`);
  const emv = "00020101021226870014br.gov.bcb.pix2565pix.itau.com.br/qr/v2/BOLECODE0000004200000000005204000053039865802BR5913ESCRITORIO6009SAO PAULO62070503***6304ABCD";
  let entryId = "";
  let chargeId = "";
  const db = new Client({ connectionString: testDatabaseUrl() });
  await db.connect();
  try {
    const org = (await db.query(`SELECT m.organization_id AS id FROM memberships m JOIN users u ON u.id = m.user_id WHERE u.email = $1`, [email])).rows[0].id as string;
    await db.query(`INSERT INTO fee_itau_pix_configs (id, organization_id, client_id_enc, client_secret_enc, pix_key, webhook_token, sandbox, beneficiary_id, boleto_enabled, boleto_tested_at, updated_at) VALUES ($1, $2, 'x', 'x', '12345678000199', $3, true, '150000123456', true, now(), now())`, [randomUUID(), org, randomUUID().replace(/-/g, "")]);
    const client = (await db.query(`INSERT INTO clients (id, organization_id, name, type, document, address_street, address_number, address_district, address_city, address_state, address_zip, updated_at) VALUES ($1, $2, $3, 'PERSON', '52998224725', 'Avenida Paulista', '1000', 'Bela Vista', 'São Paulo', 'SP', '01310100', now()) RETURNING id`, [randomUUID(), org, `JOSÉ ÁVILA ${id}`])).rows[0].id as string;
    entryId = (await db.query(`INSERT INTO finance_entries (id, organization_id, kind, type, description, amount, issue_date, due_date, client_id, status, updated_at) VALUES ($1, $2, 'RECEIVABLE', 'FEE', $3, 1250, current_date, $4, $5, 'OPEN', now()) RETURNING id`, [randomUUID(), org, `Honorários ${id}`, due, client])).rows[0].id as string;
    chargeId = (await db.query(`INSERT INTO fee_pix_charges (id, organization_id, entry_id, client_id, txid, kind, value, due_date, status, pix_copia_e_cola, boleto_our_number, boleto_line, updated_at) VALUES ($1, $2, $3, $4, $5, 'BOLECODE', 1250, $6, 'PENDING', $7, '00000042', $8, now()) RETURNING id`, [randomUUID(), org, entryId, client, `BOLECODE${id}`.padEnd(26, "0"), due, emv, line])).rows[0].id as string;
  } finally {
    await db.end();
  }

  // configuração
  await page.goto("/financeiro/cobranca");
  await page.getByText("Configurar banco (peça ao seu contador ou suporte)").click();
  await expect(page.getByText("Boleto Itaú com Pix (bolecode)")).toBeVisible();
  await expect(page.locator("#boleto-itau").getByLabel("Agência")).toHaveValue("1500");
  await expect(page.getByText("Boleto Itaú ligado")).toBeVisible();

  // prazo do Pix: padrão 7 dias; muda para 2 horas e continua salvo depois de recarregar
  await expect(page.getByLabel("Prazo para o cliente pagar o Pix")).toHaveValue("7");
  await expect(page.getByLabel("Unidade do prazo")).toHaveValue("dias");
  await page.getByLabel("Prazo para o cliente pagar o Pix").fill("2");
  await page.getByLabel("Unidade do prazo").selectOption("horas");
  await page.getByRole("button", { name: "Salvar prazo" }).click();
  await expect(page.getByText("Prazo salvo. Vale para os próximos Pix gerados.")).toBeVisible();
  await page.reload();
  await page.getByText("Configurar banco (peça ao seu contador ou suporte)").click();
  await expect(page.getByLabel("Prazo para o cliente pagar o Pix")).toHaveValue("2");
  await expect(page.getByLabel("Unidade do prazo")).toHaveValue("horas");
  await page.locator("#boleto-itau").screenshot({ path: "test-results/boleto-itau-config.png" });
  // extrato Itaú (configuração na mesma página)
  await expect(page.getByText("Extrato Itaú (conciliação bancária)")).toBeVisible();
  await expect(page.getByLabel("Usar o certificado do Pix Itaú")).toHaveCount(0); // Pix sem certificado neste cenário
  await page.locator("#extrato-itau").screenshot({ path: "test-results/extrato-itau-config.png" });

  // lançamento
  await page.goto(`/financeiro/lancamentos/${entryId}`);
  await expect(page.getByRole("button", { name: "Gerar boleto com Pix" })).toBeVisible();
  await expect(page.getByTestId("boleto-line")).toContainText(line.slice(0, 5));
  await expect(page.getByText("nosso número 00000042", { exact: false })).toBeVisible();
  await expect(page.getByRole("img", { name: "QR Code do Pix" })).toBeVisible();
  await page.locator("#pix-itau").screenshot({ path: "test-results/boleto-itau-lancamento.png" });

  // boleto para imprimir
  await page.goto(`/boleto-itau/${chargeId}`);
  await expect(page.getByRole("region", { name: "Ficha de compensação" })).toBeVisible();
  await expect(page.getByText(`JOSÉ ÁVILA ${id}`).first()).toBeVisible();
  await expect(page.getByText("R$ 1.250,00").first()).toBeVisible();
  await expect(page.getByRole("img", { name: "QR Code Pix do boleto" })).toBeVisible();
  await expect(page.locator("svg[aria-label=\"Código de barras do boleto\"]")).toBeVisible();
  await page.screenshot({ path: "test-results/boleto-itau-impressao.png", fullPage: true });
});
