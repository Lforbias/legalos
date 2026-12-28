import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient } from "@prisma/client";
import { expect, test, type Page } from "@playwright/test";
import { completeWelcomeOnboarding } from "./support/welcome";

const uid = () => Math.random().toString(36).slice(2, 8);
const shot = async (page: Page, name: string) => { if (process.env.TELAS) await page.screenshot({ path: `${process.env.TELAS}/${name}.png`, fullPage: true }); };

async function signUp(page: Page) {
  const id = uid();
  await page.goto("/register");
  await page.getByLabel("Nome completo").fill(`Dona R${id}`);
  await page.getByLabel("E-mail").fill(`dona-r-${id}@example.test`);
  await page.getByLabel("Senha", { exact: true }).fill("SenhaForte123");
  await page.getByRole("button", { name: "Criar conta" }).click();
  await completeWelcomeOnboarding(page, `Banca R ${id}`);
  await expect(page.getByRole("heading", { name: /Bom dia|Boa tarde|Boa noite/ })).toBeVisible();
  return id;
}

test("agenda recolhe atrasados, conclui evento em janela, exporta; prazo edita em janela e reabre", async ({ page }) => {
  const id = await signUp(page);
  await page.goto("/processos/novo");
  await page.getByLabel("Título do caso ou processo").fill(`Caso ${id}`);
  await page.getByRole("button", { name: "Salvar caso ou processo" }).click();
  await expect(page.getByRole("heading", { name: `Caso ${id}` })).toBeVisible();
  const caseUrl = page.url().split("?")[0]!;

  await page.goto("/tarefas/nova");
  await page.getByLabel("Título", { exact: true }).fill(`Antiga ${id}`);
  await page.getByLabel("Vencimento").fill("2020-01-02");
  await page.getByRole("button", { name: "Salvar tarefa" }).click();
  await expect(page.getByRole("heading", { name: `Antiga ${id}` })).toBeVisible();

  // evento de hoje, ligado ao processo
  await page.goto(`${caseUrl}?aba=historico`);
  await page.getByRole("button", { name: "Nova atividade" }).click();
  const nova = page.getByRole("dialog", { name: "Nova atividade" });
  await nova.getByRole("button", { name: "Reunião ou evento", exact: true }).click();
  await nova.getByLabel("Título", { exact: true }).fill(`Reunião ${id}`);
  // depois das 18h o formulário sugere o próximo dia útil; o teste precisa de um compromisso hoje
  await nova.getByLabel("Data", { exact: true }).fill(new Intl.DateTimeFormat("en-CA", { timeZone: "America/Sao_Paulo" }).format(new Date()));
  await nova.getByRole("button", { name: "Agendar" }).click();
  await expect(nova).toBeHidden();
  await expect(page.getByTestId("case-pending").getByRole("link", { name: `Reunião ${id}` })).toBeVisible();

  // atrasados abertos; recolhem no clique
  await page.goto("/agenda");
  const late = page.getByTestId("agenda-late");
  await expect(late.getByText(`Antiga ${id}`)).toBeVisible();
  await late.locator("summary").click();
  await expect(late.getByText(`Antiga ${id}`)).toBeHidden();
  await shot(page, "agenda-recolhida");

  // Hoje: só o dia, sem atrasados
  await page.getByRole("link", { name: "Hoje", exact: true }).click();
  await expect(page).toHaveURL(/visao=dia/);
  await expect(page.getByTestId("agenda-late")).toHaveCount(0);

  // evento abre em janela e conclui num clique, levando o que foi ajustado
  await page.getByTestId("agenda-row").filter({ hasText: `Reunião ${id}` }).click();
  const janela = page.getByRole("dialog", { name: "Evento" });
  await janela.getByLabel("Local / link").fill("Sala 2");
  await shot(page, "evento-janela");
  await janela.getByRole("button", { name: "Concluir evento" }).click();
  await janela.getByRole("button", { name: "Sim, concluir" }).click();
  await expect(janela).toBeHidden();
  await expect(page).toHaveURL(/\/agenda/);
  await expect(page.getByTestId("agenda-row").filter({ hasText: `Reunião ${id}` })).toHaveCount(0);
  await page.goto("/agenda?visao=dia&status=done");
  await expect(page.getByTestId("agenda-row").filter({ hasText: `Reunião ${id}` })).toBeVisible();

  // exportação
  for (const [formato, inicio] of [["", "PK"], ["&formato=pdf", "%PDF"]] as const) {
    const res = await page.request.get(`/api/export/agenda?status=all${formato}`);
    expect(res.status()).toBe(200);
    expect((await res.body()).subarray(0, inicio.length).toString()).toBe(inicio);
  }

  // prazo: edição em janela sem trocar processo; cumprir e reabrir
  await page.goto(`${caseUrl}?aba=historico`);
  await page.getByRole("button", { name: "Nova atividade" }).click();
  await nova.getByRole("button", { name: "Prazo", exact: true }).click();
  await nova.getByLabel("Título", { exact: true }).fill(`Manifestação ${id}`);
  await nova.getByLabel("Data fatal").fill("2030-05-13");
  await nova.getByRole("button", { name: "Salvar prazo" }).click();
  await expect(nova).toBeHidden();
  await expect(page.getByTestId("case-pending")).toContainText(`Dona R${id}`);
  await shot(page, "processo-atividades");
  await page.getByTestId("case-pending").getByRole("link", { name: `Manifestação ${id}` }).click();
  await page.getByRole("button", { name: "Editar", exact: true }).click();
  const editar = page.getByRole("dialog", { name: "Editar prazo" });
  await expect(editar.getByText("Processo e cliente não mudam")).toBeVisible();
  await editar.getByLabel("Observações").fill("aguardar o pagamento");
  await shot(page, "prazo-editar");
  await editar.getByRole("button", { name: "Salvar alterações" }).click();
  await expect(editar).toBeHidden();
  await page.getByRole("button", { name: "Validar prazo" }).click();
  await page.getByLabel("Conferi a data e a contagem").check();
  await page.getByRole("button", { name: "Confirmar validação" }).click();
  await page.getByRole("button", { name: "Marcar como cumprido" }).click();
  await page.getByRole("button", { name: "Reabrir prazo" }).click();
  await page.getByLabel("Motivo da reabertura").fill("Marcado por engano");
  await page.getByRole("button", { name: "Reabrir", exact: true }).click();
  await expect(page.getByText(/Reaberto por .*Marcado por engano/)).toBeVisible();
  await shot(page, "prazo-reaberto");

  // processos: filtro por movimentação e limpar
  await page.goto("/processos?semde=2020-01-01&semate=2030-01-01");
  await expect(page.getByRole("link", { name: `Caso ${id}` })).toBeVisible();
  await page.goto("/processos?movde=2020-01-01");
  await expect(page.getByText("Nenhum processo encontrado com esses filtros.")).toBeVisible();
  await shot(page, "processos-filtros");
  await page.getByRole("link", { name: "Limpar filtros" }).click();
  await expect(page.getByRole("link", { name: `Caso ${id}` })).toBeVisible();
});

test("publicação: salva e valida num clique, não duplica e o prazo mostra o texto", async ({ page }) => {
  const id = await signUp(page);
  await page.goto("/processos/novo");
  await page.getByLabel("Título do caso ou processo").fill(`Caso ${id}`);
  await page.getByRole("button", { name: "Salvar caso ou processo" }).click();
  await expect(page.getByRole("heading", { name: `Caso ${id}` })).toBeVisible();
  const caseId = page.url().split("/processos/")[1]!.split("?")[0]!;

  const db = new PrismaClient({ adapter: new PrismaPg({ connectionString: process.env.TEST_DATABASE_URL ?? "postgresql://legalos:legalos_dev@localhost:5432/legalos_test" }) });
  const { organizationId } = await db.case.findUniqueOrThrow({ where: { id: caseId } });
  const notice = await db.courtNotice.create({ data: { organizationId, caseId, title: `Intimação ${id}`, content: `Manifeste-se a parte no prazo de 5 dias. Texto ${id}.`, source: "IMPORTED", sourceSystem: "djen", originKind: "DJEN_PUBLICATION", publishedAt: new Date(), receivedAt: new Date(), contentHash: `teste-${id}` } });
  await db.$disconnect();

  await page.goto(`/escritorio/juridico/publicacoes/${notice.id}`);
  await page.getByRole("button", { name: "Salvar e validar" }).click();
  await expect(page.getByText("Validado", { exact: true }).first()).toBeVisible();
  await shot(page, "publicacao-validada");
  // mudar a data e salvar de novo não cria um segundo prazo
  await page.getByLabel("Data fatal").fill("2030-01-15");
  await page.getByRole("button", { name: "Salvar prazo" }).click();
  await expect(page.getByText(/já gerou o prazo/)).toBeVisible();

  await page.getByRole("link", { name: /^Prazo: / }).click();
  await expect(page.getByRole("heading", { name: "Publicação que originou o prazo" })).toBeVisible();
  await expect(page.getByText(`Texto ${id}.`)).toBeVisible();
  await shot(page, "prazo-publicacao");
});
