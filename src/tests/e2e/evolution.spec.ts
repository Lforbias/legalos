import { expect, test } from "@playwright/test";
import { Client } from "pg";
import { completeWelcomeOnboarding } from "./support/welcome";

test("Evolution: cinco departamentos com Jurídico integrado, navegação, Desktop e permissões", async ({ page }, testInfo) => {
  const id = crypto.randomUUID().slice(0, 8);
  const email = `evolution-${id}@example.test`;
  await page.goto("/register");
  await page.getByLabel("Nome completo").fill("Pessoa Evolution");
  await page.getByLabel("E-mail").fill(email);
  await page.getByLabel("Senha", { exact: true }).fill("SenhaForte123");
  await page.getByRole("button", { name: "Criar conta", exact: true }).click();
  await completeWelcomeOnboarding(page, `Escritório Evolution ${id}`);
  await expect(page.getByRole("heading", { name: /Bom dia|Boa tarde|Boa noite/ })).toBeVisible();

  await page.setViewportSize({ width: 390, height: 900 });
  await page.getByRole("button", { name: "Abrir menu", exact: true }).click();
  await page.getByRole("dialog", { name: "Menu", exact: true }).getByRole("link", { name: "Início", exact: true }).click();
  await expect(page).toHaveURL(/\/escritorio$/);
  // Início, visão "Meu": saudação, resumo pessoal, sem cartões de departamento (o menu já faz isso).
  const lobby = page.getByRole("main");
  await expect(lobby.getByRole("heading", { level: 1, name: /^(Bom dia|Boa tarde|Boa noite), Pessoa\.?$/ })).toBeVisible();
  await expect(lobby.getByRole("link", { name: /Abrir meu dia/ })).toHaveAttribute("href", "/escritorio/juridico");
  await expect(lobby.getByTestId("lobby-area-juridico")).toHaveCount(0);
  await expect(lobby.getByText(/Evolution 1\.0|Ethos/)).toHaveCount(0);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  await page.screenshot({ path: testInfo.outputPath("lobby-390.png"), fullPage: true });

  const departments = [
    ["juridico", "Jurídico", "/processos"],
    ["atendimento", "WhatsApp", "/atendimento"],
    ["comercial", "Comercial", "/crm"],
    ["financeiro", "Financeiro", "/financeiro/lancamentos"], // a visão geral do financeiro é /financeiro
    ["administracao", "Administração & Gestão", "/integracoes"],
  ];

  for (const width of [1440, 390]) {
    await page.setViewportSize({ width, height: 900 });
    for (const [slug, title, target] of departments) {
      const response = await page.goto(`/escritorio/${slug}`);
      expect(response?.status()).toBe(200);
      const main = page.getByRole("main");
      await expect(main.getByRole("heading", { level: 1, name: title, exact: true })).toBeVisible();
      await expect(main.locator(`a[href="${target}"]`).filter({ visible: true }).first()).toBeVisible();
      await expect(main.getByText(/Não foi possível carregar/)).toHaveCount(0);
      expect(await main.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
      const header = page.getByRole("banner");
      expect(await header.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
      await page.screenshot({ path: testInfo.outputPath(`${slug}-${width}.png`) });
      await main.locator(`a[href="${target}"]`).filter({ visible: true }).first().click();
      await expect(page).toHaveURL(url => url.pathname === target);
      await expect(page.getByRole("main").getByRole("heading", { level: 1 })).toBeVisible();
      if (width === 390) await page.getByRole("button", { name: "Abrir menu", exact: true }).click();
      await expect(page.locator("[data-space]").first()).toHaveAttribute("data-space", "evolution");
      const menu = page.getByRole("navigation", { name: "Navegação Evolution" });
      await expect(menu).toBeVisible();
      await expect(menu.locator(`a[href="${target}"]`)).toHaveAttribute("aria-current", "page");
    }
  }

  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/escritorio");
  await page.getByRole("button", { name: "Menu do usuário" }).click();
  await expect(page.getByRole("menuitem", { name: "Pastas dos clientes" })).toBeVisible();
  await page.keyboard.press("Escape");
  await page.getByRole("searchbox", { name: "Busca global" }).fill("Processos");
  await expect(page.getByRole("link", { name: "Processos e casos", exact: true })).toBeVisible();
  await expect(page.getByRole("link", { name: "Voltar para Ethos" })).toHaveCount(0);
  // a lista da busca fica por cima do alternador "Meu | Escritório": fecha como a pessoa faria
  await page.keyboard.press("Escape");
  await page.getByRole("link", { name: "Escritório", exact: true }).click();
  await expect(page).toHaveURL(/\/escritorio\?visao=escritorio$/);
  await expect(page.getByRole("navigation", { name: "Navegação Evolution" })).toBeVisible();

  await page.goto("/tarefas/nova");
  await page.getByLabel("Título", { exact: true }).fill(`Conferência Evolution ${id}`);
  await page.getByRole("button", { name: "Salvar tarefa", exact: true }).click();
  await expect(page.getByRole("heading", { name: `Conferência Evolution ${id}`, exact: true })).toBeVisible();
  // Jurídico (já fundido com a Minha Mesa): o cartão conta a tarefa e abre a lista exata na Agenda
  await page.goto("/escritorio/juridico");
  const cards = page.getByTestId("juridico-cards");
  const taskCard = cards.getByRole("link", { name: /Tarefas pendentes: 1/ });
  await expect(taskCard).toBeVisible();
  await taskCard.click();
  await expect(page).toHaveURL(url => url.pathname === "/agenda" && url.searchParams.get("tipos") === "TASK" && url.searchParams.get("periodo") === "todos");
  await expect(page.getByText(`Conferência Evolution ${id}`).first()).toBeVisible();
  await page.screenshot({ path: testInfo.outputPath("juridico-operacao.png") });

  const db = new Client({ connectionString: process.env.TEST_DATABASE_URL ?? "postgresql://legalos:legalos_dev@localhost:5432/legalos_test" });
  await db.connect();
  try {
    const changed = await db.query(`
      UPDATE memberships m SET role_id = r.id
      FROM users u, roles r
      WHERE m.user_id = u.id AND u.email = $1 AND r.organization_id = m.organization_id
        AND r.key = 'FINANCE'
    `, [email]);
    expect(changed.rowCount).toBe(1);
    await db.query(`
      UPDATE roles SET permissions = array_remove(permissions, 'clients:read')
      WHERE id IN (
        SELECT m.role_id FROM memberships m JOIN users u ON u.id = m.user_id WHERE u.email = $1
      )
    `, [email]);
  } finally {
    await db.end();
  }
  await page.goto("/escritorio");
  await page.getByRole("button", { name: "Menu do usuário" }).click();
  await expect(page.getByRole("menuitem", { name: "Pastas dos clientes" })).toHaveCount(0);
  await page.keyboard.press("Escape");
  const nav = page.getByRole("navigation", { name: "Navegação Evolution" });
  await nav.getByRole("button", { name: "Jurídico", exact: true }).click();
  await nav.getByRole("link", { name: "Visão geral", exact: true }).click();
  await expect(page).toHaveURL(/\/escritorio\/juridico$/);
  await expect(page.getByRole("link", { name: "Caixa de entrada", exact: true })).toHaveCount(0);
});
