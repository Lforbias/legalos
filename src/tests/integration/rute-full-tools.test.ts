import { randomUUID } from "node:crypto";
import { beforeAll, describe, expect, it } from "vitest";
import { db } from "@/lib/db/client";
import { ValidationError } from "@/lib/permissions/check";
import { TOOL_SECTOR } from "@/server/agents/registry/sectors";
import { createAccount, createEntry } from "@/server/services/finance.service";
import { createBoard, createCard, getBoard } from "@/server/services/kanban.service";
import { approveProposal, KINDS } from "@/server/services/rute-proposal.service";
import { setRuteFeature } from "@/server/services/rute-settings.service";
import { callTool, toolList, type ToolScope } from "@/server/services/rute-tools.service";
import { makeOrgWithOwner } from "./helpers";

const origin = { via: "API" as const, connection: "test", provider: "API" };
const READ = new Set<ToolScope>(["read"]);
const PROPOSE = new Set<ToolScope>(["propose"]);
const EXECUTE = new Set<ToolScope>(["execute"]);
const ALL = new Set<ToolScope>(["read", "propose", "execute"]);

const NEW_READS = ["ver_lancamento", "fluxo_de_caixa", "saldos_contas", "inadimplencia", "resultado_por_centro_custo", "listar_cobrancas_honorarios", "listar_contratos_honorarios", "a_faturar", "listar_faturas", "previsao_honorarios", "relogio_intimacao", "dossie_intimacao", "sugerir_prazo_da_intimacao", "listar_quadros", "ver_quadro", "listar_calculos", "ver_calculo", "simular_calculo", "relatorio", "jurimetria_processo", "minhas_horas", "transcrever_audio_chat"];
const NEW_PROPOSALS = ["propor_lancamento", "propor_pagamento", "propor_cancelamento_lancamento", "propor_cobranca_honorario", "propor_fatura", "propor_contrato_honorarios", "propor_atribuicao_intimacao", "propor_vinculo_intimacao", "propor_intimacao_tratada", "propor_descarte_intimacao", "propor_validacao_prazo", "propor_cumprimento_prazo", "propor_cancelamento_prazo", "propor_atualizacao_prazo", "propor_cartao", "propor_movimento_cartao", "propor_atualizacao_cartao", "propor_etapa_oportunidade", "propor_perda_oportunidade", "propor_atividade_oportunidade", "propor_conversao_oportunidade", "propor_documento_de_modelo", "propor_calculo", "propor_contato_cliente", "propor_arquivamento_cliente", "propor_exclusao_tarefa", "propor_mensagem_cliente"];
const NEW_EXECUTES = ["criar_lancamento", "criar_contrato_honorarios", "atribuir_intimacao", "vincular_intimacao_processo", "marcar_intimacao_tratada", "descartar_intimacao", "cumprir_prazo", "atualizar_prazo", "criar_cartao", "mover_cartao", "atualizar_cartao", "mudar_etapa_oportunidade", "marcar_oportunidade_perdida", "registrar_atividade_oportunidade", "converter_oportunidade", "gerar_documento_de_modelo", "salvar_calculo", "adicionar_contato_cliente"];
const HIGH = ["propor_pagamento", "propor_cancelamento_lancamento", "propor_cobranca_honorario", "propor_fatura", "propor_descarte_intimacao", "propor_validacao_prazo", "propor_cumprimento_prazo", "propor_cancelamento_prazo", "propor_conversao_oportunidade", "propor_arquivamento_cliente", "propor_exclusao_tarefa", "propor_mensagem_cliente"];

describe("Catálogo completo da RUTE (financeiro, honorários, intimações, prazos, Kanban, CRM, cálculos...)", () => {
  let a: Awaited<ReturnType<typeof makeOrgWithOwner>>;
  let accountId: string;
  let entryId: string;
  let clientId: string;
  beforeAll(async () => {
    a = await makeOrgWithOwner("rute-completa");
    await setRuteFeature(a.ctx, "mcp", true, { consent: true });
    await setRuteFeature(a.ctx, "proposals", true);
    accountId = (await createAccount(a.ctx, { name: "Banco principal", kind: "CHECKING", initialBalance: "1.000,00", openingDate: "2026-01-01" })).id;
    clientId = (await db.client.create({ data: { organizationId: a.org.id, name: "Cliente Completo", type: "PERSON", phone: "11999998888" } })).id;
    entryId = (await createEntry(a.ctx, { kind: "RECEIVABLE", type: "FEE", description: "Honorários iniciais", amount: "2.500,00", issueDate: "2026-11-01", dueDate: "2026-11-10", accountId: "", categoryId: "", costCenterId: "", clientId, caseId: "", counterparty: "", notes: "", installments: "1" })).id;
  });

  it("toda ferramenta nova aparece para o dono, no escopo certo, e as de leitura/proposta têm setor", () => {
    const tools = new Map(toolList(a.ctx, ALL).map((t) => [t.name, t]));
    for (const n of NEW_READS) expect(tools.get(n)?.scope, n).toBe("read");
    for (const n of NEW_PROPOSALS) expect(tools.get(n)?.scope, n).toBe("propose");
    for (const n of NEW_EXECUTES) expect(tools.get(n)?.scope, n).toBe("execute");
    for (const n of [...NEW_READS, ...NEW_PROPOSALS]) expect(TOOL_SECTOR[n], n).toBeTruthy();
    for (const n of HIGH) expect(KINDS[tools.get(n)!.proposalKind!].risk, n).toBe("HIGH");
    // contratos sem campos internos
    for (const n of NEW_PROPOSALS) for (const k of ["expectedUpdatedAt", "targetTitle", "columnName"]) expect(tools.get(n)!.input.properties[k], `${n}.${k}`).toBeUndefined();
  });

  it("dinheiro, exclusões, validação/cancelamento de prazo e mensagens a clientes nunca têm ação direta", () => {
    const exec = toolList(a.ctx, EXECUTE).map((t) => t.name);
    for (const n of ["registrar_pagamento", "cancelar_lancamento", "gerar_cobranca_honorario", "emitir_fatura", "validar_prazo", "cancelar_prazo", "arquivar_cliente", "excluir_tarefa"]) expect(exec).not.toContain(n);
    expect(exec.filter((n) => /mensagem|whatsapp|enviar/.test(n))).toEqual([]);
    const msg = toolList(a.ctx, ALL).filter((t) => t.proposalKind === "CLIENT_MESSAGE");
    expect(msg.map((t) => [t.name, t.scope])).toEqual([["propor_mensagem_cliente", "propose"]]);
    expect(KINDS.CLIENT_MESSAGE.risk).toBe("HIGH");
  });

  it("os validadores recusam entrada ruim", async () => {
    expect((await callTool(a.ctx, READ, origin, "ver_lancamento", { id: "nao-e-uuid" })).status).toBe(422);
    expect((await callTool(a.ctx, READ, origin, "simular_calculo", { kind: "INVENTADO", dados: {} })).status).toBe(422);
    expect((await callTool(a.ctx, READ, origin, "relatorio", { tipo: "vendas" })).status).toBe(422);
    expect((await callTool(a.ctx, READ, origin, "fluxo_de_caixa", { meses: 99 })).status).toBe(422);
    expect((await callTool(a.ctx, PROPOSE, origin, "propor_lancamento", { kind: "RECEIVABLE", description: "Teste", amount: "abc", dueDate: "2026-12-20" })).status).toBe(422);
    expect((await callTool(a.ctx, PROPOSE, origin, "propor_pagamento", { entryId, amount: "10", paidOn: "20/11/2026", accountId })).status).toBe(422);
    expect((await callTool(a.ctx, PROPOSE, origin, "propor_mensagem_cliente", { clientId, text: "Olá", telefone: "11999990000" })).status).toBe(422);
    expect((await callTool(a.ctx, EXECUTE, origin, "criar_lancamento", { kind: "QUALQUER", description: "x", amount: "10", dueDate: "2026-12-01" })).status).toBe(422);
    expect((await callTool(a.ctx, EXECUTE, origin, "mover_cartao", { cardId: randomUUID() })).status).toBe(422);
  });

  it("leituras devolvem dados: saldos, caixa, lançamento, Kanban, relatório e simulação de cálculo", async () => {
    const saldos = await callTool(a.ctx, READ, origin, "saldos_contas", {});
    expect(saldos.ok).toBe(true);
    expect((saldos.data as { contas: { id: string; saldo: { valor: number } }[] }).contas.find((c) => c.id === accountId)?.saldo.valor).toBe(1000);
    const fluxo = await callTool(a.ctx, READ, origin, "fluxo_de_caixa", { meses: 3 });
    expect(fluxo.ok).toBe(true);
    expect((fluxo.data as { meses: unknown[] }).meses).toHaveLength(5);
    const lanc = await callTool(a.ctx, READ, origin, "ver_lancamento", { id: entryId });
    expect(lanc.data).toMatchObject({ id: entryId, valor: { valor: 2500, formatado: "R$ 2.500,00" }, vencimento: "10/11/2026", situacao: "OPEN" });
    expect((await callTool(a.ctx, READ, origin, "inadimplencia", {})).ok).toBe(true);
    expect((await callTool(a.ctx, READ, origin, "a_faturar", {})).data).toMatchObject({ clientes: [{ cliente_id: clientId }] });

    const boardId = await createBoard(a.ctx, "Controladoria");
    await createCard(a.ctx, boardId, { title: "Conferir publicações" });
    const quadros = await callTool(a.ctx, READ, origin, "listar_quadros", {});
    expect(quadros.data).toMatchObject({ quadros: [{ id: boardId, nome: "Controladoria", cartoes_abertos: 1 }] });
    const quadro = await callTool(a.ctx, READ, origin, "ver_quadro", { id: boardId });
    expect((quadro.data as { colunas: { cartoes: { titulo: string }[] }[] }).colunas[0]!.cartoes[0]!.titulo).toBe("Conferir publicações");

    const rel = await callTool(a.ctx, READ, origin, "relatorio", { tipo: "prazos" });
    expect(rel.ok).toBe(true);
    expect(rel.data).toMatchObject({ tipo: "prazos", dados: { total: 0 } });

    const calc = await callTool(a.ctx, READ, origin, "simular_calculo", { kind: "PRAZO", dados: { actKey: "cpc-contestacao", intimacao: "2026-03-02" } });
    expect(calc.ok).toBe(true);
    expect(calc.data).toMatchObject({ salvo: false });
    expect(await db.calculation.count({ where: { organizationId: a.org.id } })).toBe(0);
  });

  it("propor_lancamento cria proposta pendente e só a aprovação grava o lançamento", async () => {
    const r = await callTool(a.ctx, PROPOSE, origin, "propor_lancamento", { kind: "PAYABLE", type: "EXPENSE", description: "Custas de diligência", amount: 350.5, dueDate: "2026-12-20" });
    expect(r.ok).toBe(true);
    const p = r.data as { id: string; status: string };
    expect(p.status).toBe("PENDING");
    expect(await db.financeEntry.count({ where: { organizationId: a.org.id, description: "Custas de diligência" } })).toBe(0);
    const res = await approveProposal(a.ctx, p.id);
    const e = await db.financeEntry.findUniqueOrThrow({ where: { id: res.id } });
    expect(e).toMatchObject({ kind: "PAYABLE", type: "EXPENSE", description: "Custas de diligência" });
    expect(e.amount.toString()).toBe("350.5");
  });

  it("propor_pagamento é de maior risco: exige confirmação reforçada e baixa o saldo", async () => {
    const r = await callTool(a.ctx, PROPOSE, origin, "propor_pagamento", { entryId, amount: "1.000,00", paidOn: "2026-11-15", accountId, method: "PIX" });
    expect(r.ok).toBe(true);
    const id = (r.data as { id: string }).id;
    await expect(approveProposal(a.ctx, id)).rejects.toBeInstanceOf(ValidationError);
    await approveProposal(a.ctx, id, { confirmHighRisk: true });
    const e = await db.financeEntry.findUniqueOrThrow({ where: { id: entryId } });
    expect(e.status).toBe("PARTIAL");
    expect(e.paidAmount.toString()).toBe("1000");
  });

  it("propor_intimacao_tratada encerra a intimação na aprovação", async () => {
    const n = await db.courtNotice.create({ data: { organizationId: a.org.id, title: "Intimação para contestar", content: "Fica a parte intimada para apresentar contestação no prazo legal.", contentHash: randomUUID(), receivedAt: new Date("2026-11-20") } });
    const r = await callTool(a.ctx, PROPOSE, origin, "propor_intimacao_tratada", { noticeId: n.id });
    expect(r.ok).toBe(true);
    expect((await db.courtNotice.findUniqueOrThrow({ where: { id: n.id } })).status).not.toBe("PROCESSED");
    await approveProposal(a.ctx, (r.data as { id: string }).id);
    expect((await db.courtNotice.findUniqueOrThrow({ where: { id: n.id } })).status).toBe("PROCESSED");
    const sug = await callTool(a.ctx, READ, origin, "sugerir_prazo_da_intimacao", { noticeId: n.id, dataCiencia: "2026-11-20" });
    expect(sug.ok).toBe(true);
    expect(sug.data).toMatchObject({ intimacao_id: n.id, data_ciencia: "20/11/2026" });
  });

  it("propor_movimento_cartao move o cartão só depois da aprovação; ação direta move na hora", async () => {
    const boardId = await createBoard(a.ctx, "Fluxo de peças");
    const card = await createCard(a.ctx, boardId, { title: "Redigir réplica" });
    const cols = (await getBoard(a.ctx, boardId)).columns;
    const r = await callTool(a.ctx, PROPOSE, origin, "propor_movimento_cartao", { cardId: card.id, columnId: cols[1]!.id });
    expect(r.ok).toBe(true);
    expect((await db.kanbanCard.findUniqueOrThrow({ where: { id: card.id } })).columnId).toBe(cols[0]!.id);
    await approveProposal(a.ctx, (r.data as { id: string }).id);
    expect((await db.kanbanCard.findUniqueOrThrow({ where: { id: card.id } })).columnId).toBe(cols[1]!.id);
    const direct = await callTool(a.ctx, EXECUTE, origin, "mover_cartao", { cardId: card.id, columnId: cols[2]!.id });
    expect(direct.ok).toBe(true);
    expect((await db.kanbanCard.findUniqueOrThrow({ where: { id: card.id } })).columnId).toBe(cols[2]!.id);
  });

  it("propor_mensagem_cliente só registra proposta: nada sai sem aprovação", async () => {
    const r = await callTool(a.ctx, PROPOSE, origin, "propor_mensagem_cliente", { clientId, text: "Olá! Sua audiência foi confirmada para a próxima semana." });
    expect(r.ok).toBe(true);
    const p = await db.aiProposal.findUniqueOrThrow({ where: { id: (r.data as { id: string }).id } });
    expect(p).toMatchObject({ kind: "CLIENT_MESSAGE", status: "PENDING" });
    expect(await db.whatsappMessage.count({ where: { organizationId: a.org.id } })).toBe(0);
    for (const s of [READ, EXECUTE]) expect((await callTool(a.ctx, s, origin, "propor_mensagem_cliente", { clientId, text: "Teste" })).status).toBe(403);
    await expect(approveProposal(a.ctx, p.id)).rejects.toBeInstanceOf(ValidationError);
  });
});
