import { expectRetired } from "./box-retired-checks";
import { expect, test, type Page } from "@playwright/test";
import { completeWelcomeOnboarding } from "./support/welcome";

const password = "SenhaForte123";
const uid = () => Math.random().toString(36).slice(2, 8);

async function signUpWithOffice(page: Page, label: string) {
  const id = uid();
  await page.goto("/register");
  await page.getByLabel("Nome completo").fill(`Dona ${label}${id}`);
  await page.getByLabel("E-mail").fill(`dona-${label}-${id}@example.test`);
  await page.getByLabel("Senha", { exact: true }).fill(password);
  await page.getByRole("button", { name: "Criar conta" }).click();
  await completeWelcomeOnboarding(page, `Banca ${label} ${id}`);
  await expect(page.getByRole("heading", { name: /Bom dia|Boa tarde|Boa noite/ })).toBeVisible();
  return id;
}

test("tarefas, prazos (validação humana), agenda e notificações", async ({ page }) => {
  const id = await signUpWithOffice(page, "t");

  // processo para vincular
  await page.goto("/processos/novo");
  await page.getByLabel("Título do caso ou processo").fill(`Caso ${id}`);
  await page.getByRole("button", { name: "Salvar caso ou processo" }).click();
  await expect(page.getByRole("heading", { name: `Caso ${id}` })).toBeVisible();
  const caseUrl = page.url();

  // ---- tarefa: validação, criação, quadro e mudança de situação ----
  const nav = page.getByRole("navigation", { name: "Navegação Evolution" });
  // Agenda fica no alto do menu, fora dos departamentos
  await nav.getByRole("link", { name: "Agenda", exact: true }).click();
  await expect(page.getByText("Nenhuma atividade no período.")).toBeVisible();
  // na Agenda, "Nova atividade" também abre em janela
  await page.getByRole("button", { name: "Nova atividade" }).click();
  const novaNaAgenda = page.getByRole("dialog", { name: "Nova atividade" });
  await page.getByLabel("Título", { exact: true }).fill("ab");
  await page.getByRole("button", { name: "Salvar tarefa" }).click();
  await expect(page.getByText(/Informe um título/)).toBeVisible();
  await page.getByLabel("Título", { exact: true }).fill(`Revisar contrato ${id}`);
  await novaNaAgenda.getByText("Mais opções").click();
  await page.getByLabel("Prioridade").selectOption("HIGH");
  await page.getByRole("button", { name: "Salvar tarefa" }).click();
  await expect(novaNaAgenda).toBeHidden();
  await expect(page).toHaveURL(/\/agenda/);
  if (process.env.TELA) {
    await page.getByRole("button", { name: "Nova atividade" }).click();
    await page.screenshot({ path: process.env.TELA });
    await novaNaAgenda.getByRole("button", { name: "Fechar" }).click();
  }
  await page.getByRole("link", { name: `Revisar contrato ${id}` }).first().click();
  await expect(page.getByRole("heading", { name: `Revisar contrato ${id}` })).toBeVisible();

  await page.getByLabel("Comentário", { exact: true }).fill("Falta a cláusula de rescisão.");
  await page.getByRole("button", { name: "Comentar" }).click();
  await expect(page.getByText("Falta a cláusula de rescisão.")).toBeVisible();

  // a Agenda lista a tarefa a concluir; ao concluir na ficha, ela passa para "Concluídas"
  const agendaTarefas = (status: string) => `/agenda?visao=lista&tipos=TASK&periodo=todos&status=${status}`;
  await page.goto(agendaTarefas("open"));
  await expect(page.getByText(`Revisar contrato ${id}`).first()).toBeVisible();
  await page.getByText(`Revisar contrato ${id}`).first().click();
  await page.getByLabel("Situação da tarefa").selectOption("DONE");
  await expect(page.getByText(/Concluída em/)).toBeVisible();
  await page.goto(agendaTarefas("open"));
  await expect(page.getByText(`Revisar contrato ${id}`)).toHaveCount(0);
  await page.goto(agendaTarefas("done"));
  await expect(page.getByText(`Revisar contrato ${id}`).first()).toBeVisible();

  // ---- prazo: cálculo auxiliar, rascunho e validação humana ----
  await page.goto(`${caseUrl}`);
  await page.getByRole("navigation", { name: "Seções do processo" }).getByRole("link", { name: "Atividades", exact: true }).click();
  await expect(page).toHaveURL(/aba=historico/);
  // na página do processo, "Nova atividade" abre uma janela sobre ela
  await page.getByRole("button", { name: "Nova atividade" }).click();
  const janela = page.getByRole("dialog", { name: "Nova atividade" });
  await janela.getByRole("button", { name: "Prazo", exact: true }).click();
  await janela.getByLabel("Título", { exact: true }).fill(`Contestação ${id}`);
  await janela.getByLabel("Ciência / publicação").fill("2030-05-06");
  await janela.getByLabel("Dias", { exact: true }).fill("5");
  await janela.getByLabel("Contagem", { exact: true }).selectOption("BUSINESS");
  await janela.getByRole("button", { name: "Calcular sugestão" }).click();
  await expect(janela.getByText(/Sugestão: 13\/05\/2030/)).toBeVisible();
  await expect(janela.getByLabel("Data fatal")).toHaveValue("2030-05-13");
  await janela.getByRole("button", { name: "Salvar prazo" }).click();
  // salva, fecha e o prazo aparece na lista, sem sair do processo
  await expect(janela).toBeHidden();
  await expect(page).toHaveURL(/\/processos\//);
  if (process.env.TELA) {
    await page.getByRole("button", { name: "Nova atividade" }).click();
    await page.screenshot({ path: process.env.TELA });
    await janela.getByRole("button", { name: "Fechar" }).click();
  }
  await page.getByTestId("case-pending").getByRole("link", { name: `Contestação ${id}` }).click();
  await expect(page.getByRole("heading", { name: `Contestação ${id}` })).toBeVisible();
  await expect(page.getByText("Aguardando validação").first()).toBeVisible();
  await expect(page.getByText(/não foi validado/)).toBeVisible();
  await page.getByRole("button", { name: "Validar prazo" }).click();
  await page.getByLabel("Conferi a data e a contagem").check();
  await page.getByRole("button", { name: "Confirmar validação" }).click();
  await expect(page.getByText("Validado", { exact: true }).first()).toBeVisible();
  await expect(page.getByText(/Validado por/)).toBeVisible();
  await page.getByRole("button", { name: "Marcar como cumprido" }).click();
  await expect(page.getByText("Cumprido", { exact: true }).first()).toBeVisible();

  // anotação marcada como tarefa fica pendente no próprio processo
  await page.goto(`${caseUrl}?aba=historico`);
  await page.getByText("+ Nova anotação").click();
  await page.getByLabel("Anotação", { exact: true }).fill(`Pendência ${id}`);
  await page.getByLabel("É uma tarefa a fazer").check();
  await page.locator("form").filter({ has: page.getByLabel("É uma tarefa a fazer") }).getByRole("button", { name: "Criar tarefa", exact: true }).click();
  await expect(page.getByTestId("case-pending").getByText(`Pendência ${id}`)).toBeVisible();

  // linha do tempo do processo registrou o ciclo do prazo
  await page.goto(`${caseUrl}?aba=andamentos`);
  await expect(page.getByText(/Prazo validado: Contestação/)).toBeVisible();

  // ---- agenda: compromisso aparece no mês ----
  await page.goto("/agenda/novo?data=2030-05-10");
  const tipos = page.getByRole("navigation", { name: "Tipo de atividade" });
  await expect(tipos.getByRole("link")).toHaveText(["Tarefa", "Prazo", "Audiência", "Reunião ou evento"]);
  await tipos.getByRole("link", { name: "Prazo" }).click();
  await expect(page.getByLabel("Data fatal")).toHaveValue("2030-05-10");
  await tipos.getByRole("link", { name: "Audiência" }).click();
  await expect(page.getByRole("button", { name: "Agendar" })).toBeVisible();
  await page.getByLabel("Título", { exact: true }).fill(`Audiência ${id}`);
  await page.getByRole("button", { name: "Agendar" }).click();
  await expect(page).toHaveURL(/\/agenda\?mes=2030-05/);
  await expect(page.getByRole("link", { name: new RegExp(`Audiência ${id}`) }).first()).toBeVisible();

  // ---- notificações: tarefa atrasada atribuída gera aviso no sino ----
  await page.goto("/tarefas/nova");
  await page.getByLabel("Título", { exact: true }).fill(`Atrasada ${id}`);
  await page.getByLabel("Vencimento").fill("2020-01-02");
  await page.getByRole("button", { name: "Salvar tarefa" }).click();
  await expect(page.getByRole("heading", { name: `Atrasada ${id}` })).toBeVisible();
  await page.goto("/notificacoes");
  await expect(page.getByText(new RegExp(`Tarefa atrasada .*Atrasada ${id}`))).toBeVisible();
  await page.getByRole("button", { name: "Marcar todas como lidas" }).first().click();
  await expect(page.getByText("Nova", { exact: true })).toHaveCount(0);
});

test("tarefas e prazos de um escritório não aparecem em outro", async ({ page, browser }) => {
  const idA = await signUpWithOffice(page, "iso-a");
  await page.goto("/tarefas/nova");
  await page.getByLabel("Título", { exact: true }).fill(`Segredo ${idA}`);
  await page.getByRole("button", { name: "Salvar tarefa" }).click();
  await expect(page.getByRole("heading", { name: `Segredo ${idA}` })).toBeVisible();
  const taskUrl = page.url();

  const ctxB = await browser.newContext({ baseURL: taskUrl.split("/tarefas")[0] });
  const b = await ctxB.newPage();
  await signUpWithOffice(b, "iso-b");
  await b.goto(taskUrl);
  await expect(b.getByRole("heading", { name: `Segredo ${idA}` })).toHaveCount(0);
  await b.goto("/tarefas");
  await expect(b.getByText(`Segredo ${idA}`)).toHaveCount(0);
  await ctxB.close();
});

test("equipe e produtividade: carga por responsável e registro de horas", async ({ page }) => {
  const id = await signUpWithOffice(page, "eq");
  await page.goto("/tarefas/nova");
  await page.getByLabel("Título", { exact: true }).fill(`Tarefa de carga ${id}`);
  await page.getByLabel("Vencimento").fill("2020-01-02");
  await page.getByRole("button", { name: "Salvar tarefa" }).click();
  await expect(page.getByRole("heading", { name: `Tarefa de carga ${id}` })).toBeVisible();

  await page.getByRole("button", { name: "Administração & Gestão", exact:true }).click();
  await page.getByRole("link", { name: "Equipe e horas", exact: true }).first().click();
  await expect(page.getByRole("heading", { name: "Equipe e produtividade" })).toBeVisible();
  const row = page.getByRole("row", { name: new RegExp(`Dona eq${id}`) });
  await expect(row).toBeVisible();

  await page.getByLabel("Duração").fill("abc");
  await page.getByLabel("Atividade", { exact: true }).fill("Revisão de minuta");
  await page.getByRole("button", { name: "Registrar horas" }).click();
  await expect(page.getByText(/Duração inválida/)).toBeVisible();
  await page.getByLabel("Duração").fill("1:30");
  await page.getByRole("button", { name: "Registrar horas" }).click();
  await expect(page.getByText("Revisão de minuta")).toBeVisible();
  await expect(page.getByText("Total: 1h30")).toBeVisible();
  await page.getByRole("button", { name: "Excluir lançamento" }).click();
  await expect(page.getByText("Revisão de minuta")).toHaveCount(0);
});

test("caixa de entrada retirada bloqueia leitura e cadastro", async ({ request }) => {
  await expectRetired(request, ["/caixa-de-entrada", "/caixa-de-entrada/nova"]);
});

test("nova atividade: escolhido o cliente, o campo processo mostra só os dele", async ({ page }) => {
  const id = await signUpWithOffice(page, "cli");
  for (const nome of ["Alice", "Bruno"]) {
    await page.goto("/clientes/novo");
    await page.getByLabel("Nome completo").fill(`${nome} ${id}`);
    await page.getByRole("button", { name: "Salvar cliente" }).click();
    await expect(page.getByRole("heading", { name: `${nome} ${id}` })).toBeVisible();
    await page.goto("/processos/novo");
    await page.getByLabel("Título do caso ou processo").fill(`Caso de ${nome} ${id}`);
    await page.getByPlaceholder("Buscar cliente pelo nome…").fill(nome);
    await page.getByRole("button", { name: new RegExp(`${nome} ${id}`) }).click();
    await page.getByRole("button", { name: "Salvar caso ou processo" }).click();
    await expect(page.getByRole("heading", { name: `Caso de ${nome} ${id}` })).toBeVisible();
  }
  for (const tipo of ["tarefa", "prazo", "audiencia", "evento"]) {
    await page.goto(`/agenda/novo?tipo=${tipo}`);
    if (tipo === "tarefa") await page.getByText("Mais opções", { exact: true }).click();
    await page.getByLabel("Cliente", { exact: true }).fill("Alice");
    await page.getByRole("button", { name: new RegExp(`Alice ${id}`) }).click();
    await page.getByLabel("Processo", { exact: true }).click();
    await expect(page.getByRole("listbox", { name: "Processos" }).getByRole("option")).toHaveText([new RegExp(`Caso de Alice ${id}`)]);
  }
  // trocar o cliente limpa o processo que era do anterior
  await page.getByRole("listbox", { name: "Processos" }).getByRole("option").click();
  await page.getByRole("button", { name: "Remover cliente selecionado" }).click();
  await expect(page.getByRole("button", { name: "Remover processo selecionado" })).toHaveCount(0);

  await page.getByLabel("Cliente", { exact: true }).fill("Alice");
  await page.getByRole("button", { name: new RegExp(`Alice ${id}`) }).click();
  await page.getByLabel("Processo", { exact: true }).click();
  await expect(page.getByRole("listbox", { name: "Processos" }).getByRole("option")).toHaveCount(1);
  if (process.env.TELA) await page.screenshot({ path: process.env.TELA, fullPage: true });
});

test("topo do processo e atalho do + Criar abrindo em janela", async ({ page }) => {
  const id = await signUpWithOffice(page, "topo");
  await page.goto("/processos/novo");
  await page.getByLabel("Título do caso ou processo").fill(`Caso ${id}`);
  await page.getByRole("button", { name: "Salvar caso ou processo" }).click();
  await expect(page.getByRole("heading", { name: `Caso ${id}` })).toBeVisible();
  const topo = page.getByTestId("case-facts");
  await expect(topo).not.toContainText("Status:");
  await expect(topo).toContainText(`Criado por:Dona topo${id}`);

  const url = page.url();
  await page.getByRole("button", { name: "Criação rápida" }).click();
  await page.getByRole("menuitem", { name: "Nova atividade" }).click();
  const janela = page.getByRole("dialog", { name: "Nova atividade" });
  // a janela oferece o mesmo que a tela "Nova tarefa": busca de etiqueta, colaboradores e checklist
  await janela.getByText("Mais opções").click();
  for (const name of ["Etiquetas", "Colaboradores", "Checklist"]) await expect(janela.getByRole("group", { name })).toBeVisible();
  await janela.getByLabel("Título", { exact: true }).fill(`Atalho ${id}`);
  await janela.getByRole("button", { name: "Salvar tarefa" }).click();
  await expect(janela).toBeHidden();
  expect(page.url()).toBe(url);
  // salvar não pode deslocar a moldura do sistema (menu cortado)
  await expect(page.getByTestId("case-pending").getByText(`Atalho ${id}`)).toHaveCount(0);
  expect(await page.locator("[data-space]").evaluate((el) => el.scrollTop)).toBe(0);
});
