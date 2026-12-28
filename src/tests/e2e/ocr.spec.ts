import fs from "node:fs";
import path from "node:path";
import { expect, test } from "@playwright/test";
import { completeWelcomeOnboarding } from "./support/welcome";

const password = "SenhaForte123";
const uid = () => Math.random().toString(36).slice(2, 8);

test("OCR: envia imagem, extrai o texto, busca pelo conteúdo e isola entre escritórios", async ({ page, browser }) => {
  const id = uid();
  await page.goto("/register");
  await page.getByLabel("Nome completo").fill(`Dona ocr${id}`);
  await page.getByLabel("E-mail").fill(`dona-ocr-${id}@example.test`);
  await page.getByLabel("Senha", { exact: true }).fill(password);
  await page.getByRole("button", { name: "Criar conta" }).click();
  await completeWelcomeOnboarding(page, `Banca ocr ${id}`);
  await expect(page.getByRole("heading", { name: /Bom dia|Boa tarde|Boa noite/ })).toBeVisible();

  await page.goto("/processos/novo");
  await page.getByLabel("Título do caso ou processo").fill(`Caso OCR ${id}`);
  await page.getByRole("button", { name: "Salvar caso ou processo" }).click();
  await expect(page.getByRole("heading", { name: `Caso OCR ${id}` })).toBeVisible();
  await page.goto(`${page.url()}?aba=documentos`);
  await page.locator("#document-file").setInputFiles({ name: "intimacao.png", mimeType: "image/png", buffer: fs.readFileSync(path.join(process.cwd(), "src/tests/fixtures/scan.png")) });
  await expect(page.getByText("intimacao.png")).toBeVisible();

  // o texto é lido sozinho depois do envio
  await expect(async () => {
    await page.goto("/documentos?q=HEARING");
    await expect(page.getByTestId("content-count")).toContainText("1 documento", { timeout: 2_000 });
  }).toPass({ timeout: 90_000 });
  await expect(page.getByText(/Hearing scheduled for March/)).toBeVisible();

  // página do documento mostra status e prévia
  await page.getByRole("listitem").getByRole("link", { name: "intimacao.png" }).click();
  await expect(page.getByTestId("text-status")).toHaveText("Texto extraído");
  await page.getByText("Ver início do texto extraído").click();
  await expect(page.getByTestId("text-preview")).toContainText("Plaintiff requests injunction relief");

  // outro escritório não enxerga
  const other = await browser.newContext();
  const p2 = await other.newPage();
  const id2 = uid();
  await p2.goto("/register");
  await p2.getByLabel("Nome completo").fill(`Dona o2${id2}`);
  await p2.getByLabel("E-mail").fill(`dona-o2-${id2}@example.test`);
  await p2.getByLabel("Senha", { exact: true }).fill(password);
  await p2.getByRole("button", { name: "Criar conta" }).click();
  await completeWelcomeOnboarding(p2, `Banca o2 ${id2}`);
  await expect(p2.getByRole("heading", { name: /Bom dia|Boa tarde|Boa noite/ })).toBeVisible();
  await p2.goto("/documentos?q=hearing");
  await expect(p2.getByTestId("content-count")).toContainText("0 documentos");
  await other.close();
});
