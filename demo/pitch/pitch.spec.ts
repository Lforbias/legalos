import { expect, test } from "@playwright/test";

test("Pitch: login e módulos com dados fictícios", async ({ page }, testInfo) => {
  await page.goto("/login");
  await page.getByLabel("E-mail", { exact: true }).fill("demo@escritoriomodelo.test");
  await page.getByLabel("Senha", { exact: true }).fill("DemoSenha2026!");
  await page.getByRole("button", { name: /Entrar/ }).click();
  await expect(page).not.toHaveURL(/\/login/);

  const scenes = [
    ["01-processos", "/processos", "Reclamação trabalhista — horas extras e reflexos"],
    ["02-clientes", "/clientes", "Marcos Vinícius Paiva"],
    ["03-tarefas", "/tarefas", "Preparar réplica à contestação"],
    ["04-financeiro", "/financeiro", "Honorários"],
    ["05-agenda", "/agenda", "Agenda"],
  ] as const;
  for (const [name, route, content] of scenes) {
    await test.step(name, async () => {
      const response = await page.goto(route, { waitUntil: "networkidle" });
      expect(response?.status()).toBe(200);
      await expect(page).toHaveURL(new RegExp(`${route}(\\?.*)?$`));
      await expect(page.getByText(content, { exact: false }).first()).toBeVisible();
      await expect(page.getByText("Application error", { exact: false })).toHaveCount(0);
      await testInfo.attach(name, { body: await page.screenshot({ fullPage: true }), contentType: "image/png" });
    });
  }
});
