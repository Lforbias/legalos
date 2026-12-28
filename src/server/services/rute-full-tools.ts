import { conversationVisibility } from "./chat-visibility";
import { z } from "zod";
import { db } from "@/lib/db/client";
import { formatYmd, isYmd, todayYmd } from "@/lib/dates/ymd";
import { calculateDeadline } from "@/lib/deadlines/calculator";
import { deadlineSuggestion } from "@/lib/notices/triage-rules";
import { NotFoundError } from "@/lib/permissions/check";
import type { PermissionKey } from "@/lib/permissions/catalog";
import { formatMoneyBR } from "@/lib/validation/money";
import { CALC_KINDS, type CalcKind } from "@/modules/calculos/schemas";
import type { TenantContext } from "@/server/context";
import type { ToolDef } from "./rute-tools.service";
import { createProposal, PROPOSAL_SCHEMAS, type ProposalKind } from "./rute-proposal.service";
import { accountBalances, cashflow, getEntry } from "./finance.service";
import { monthlyCostCenterResult, overdueAging } from "./finance-report.service";
import { assistantOverview, listReviewItems, REVIEW_KIND_LABEL } from "./bpo.service";
import { balanceSheet, incomeStatement, periodChecklist, thirdPartyOverview, trialBalance } from "./ledger.service";
import { listFeeCharges, listFeeContracts } from "./fee-charge.service";
import { listInvoices, listToBill } from "./fee-invoice.service";
import { feeForecast } from "./fee-forecast.service";
import { getNotice } from "./notice.service";
import { noticeClock } from "./notice-clock.service";
import { noticeDossier } from "./notice-dossier.service";
import { getBoard, listBoards } from "./kanban.service";
import { getCalculation, listCalculations, runCalculation } from "./calculation.service";
import { casesReport, deadlinesReport, financeReport, noticesReport, resolvePeriod, teamReport } from "./report.service";
import { courtJurimetry } from "./jurimetry.service";
import { listMyTime } from "./team.service";
import { transcribeMessage } from "./chat-transcribe.service";
import { caseVisibility } from "./case.service";
import { FULL_INTERNAL_FIELDS } from "./rute-full-operations";

/**
 * Catálogo completo da RUTE: o que faltava para um agente (assistente de WhatsApp, MCP ou REST /api/v1/tools) fazer
 * o mesmo que um advogado faz na tela. Leituras devolvem dados compactos (ids, datas dd/mm/aaaa, dinheiro como número + texto).
 * Gravações são sempre propor_* (confirmação humana); as ações diretas equivalentes ficam em rute-action-tools.
 */

export function read<S extends z.ZodType<Record<string, unknown>>>(name: string, title: string, permission: PermissionKey, description: string, schema: S, run: (ctx: TenantContext, args: z.output<S>) => Promise<unknown>, subject?: ToolDef["subject"]): ToolDef {
  return { name, title, permission, description, scope: "read", schema,
    input: z.toJSONSchema(schema, { io: "input", unrepresentable: "any" }) as ToolDef["input"],
    ...(subject ? { subject } : {}),
    run: (ctx, args) => run(ctx, schema.parse(args) as z.output<S>) };
}

const id = z.object({ id: z.uuid() });
const ymd = z.string().refine(isYmd, "Use AAAA-MM-DD.");
const brDate = (d: Date | string | null | undefined) => (d ? formatYmd(typeof d === "string" ? d.slice(0, 10) : d.toISOString().slice(0, 10)) : null);
const brl = (v: { toString(): string } | string | number | null | undefined) => (v === null || v === undefined ? null : { valor: Number(v.toString()), formatado: formatMoneyBR(typeof v === "number" ? v.toFixed(2) : v.toString()) });

// ---------------------------------------------------------------- leituras

const READS: ToolDef[] = [
  // Financeiro
  read("ver_lancamento", "Ver lançamento financeiro", "finance:read", "Detalhe de um lançamento (a receber ou a pagar): valor, pago, saldo, vencimento, situação, vínculos e histórico de baixas. Use antes de propor pagamento, cobrança ou cancelamento. Lançamento ligado a processo sigiloso sem acesso não aparece.", id, async (ctx, a) => {
    const r = await getEntry(ctx, a.id);
    const e = r.entry;
    const saldo = Number(e.amount.toString()) - Number(e.paidAmount.toString());
    return {
      id: e.id, tipo: e.kind === "RECEIVABLE" ? "a receber" : "a pagar", natureza: e.type, descricao: e.description, situacao: e.status,
      valor: brl(e.amount), pago: brl(e.paidAmount), saldo: brl(saldo), emissao: brDate(e.issueDate), vencimento: brDate(e.dueDate),
      parcela: e.installmentNo ? `${e.installmentNo}/${e.installmentTotal}` : null, cliente: r.client, processo_id: r.caseHidden ? null : e.caseId, processo: r.caseTitle,
      conta: r.accountName, categoria: r.categoryName, centro_custo: r.costCenterName, contraparte: e.counterparty, fatura_id: e.invoiceId,
      baixas: e.payments.map((p) => ({ id: p.id, valor: brl(p.amount), data: brDate(p.paidOn), forma: p.method, conta: r.paymentAccounts.get(p.accountId) ?? null, estornada: Boolean(p.reversedAt) })),
    };
  }),
  read("fluxo_de_caixa", "Fluxo de caixa mensal", "finance:read", "Fluxo de caixa por mês: realizado (baixas efetivas) e previsto (saldo em aberto por vencimento), dos 2 meses anteriores até N meses à frente, mais vencidos acumulados. Use para 'quanto entra/sai', 'previsão de caixa'.", z.object({ meses: z.number().int().min(1).max(24).default(6) }), async (ctx, a) => {
    const r = await cashflow(ctx, a.meses);
    return { hoje: brDate(r.today), meses: r.months.map((m) => ({ mes: m.month, recebido: brl(m.realizedIn), pago: brl(m.realizedOut), a_receber: brl(m.expectedIn), a_pagar: brl(m.expectedOut) })), vencidos_a_receber: brl(r.overdueIn), vencidos_a_pagar: brl(r.overdueOut) };
  }),
  read("saldos_contas", "Saldos atuais das contas", "finance:read", "Saldo atual de cada conta financeira (saldo inicial + recebimentos − pagamentos não estornados). Use para 'quanto tem em caixa/no banco'.", z.object({}), async (ctx) => {
    const rows = await accountBalances(ctx);
    return { contas: rows.map((r) => ({ id: r.id, nome: r.name, tipo: r.kind, ativa: r.active, saldo: brl(r.balance) })), total: brl(rows.reduce((n, r) => n + Number(r.balance), 0)) };
  }),
  read("inadimplencia", "Inadimplência por faixa de atraso", "finance:read", "Valores vencidos e não pagos por faixa de atraso (1–30, 31–60, 61–90, mais de 90 dias), a receber e a pagar. Use para 'quem/quanto está atrasado', 'inadimplência'. Para a lista de lançamentos vencidos use buscar_lancamentos com status vencido.", z.object({}), async (ctx) => {
    const rows = await overdueAging(ctx);
    return { faixas: rows.map((r) => ({ faixa: r.label, a_receber: brl(r.receivable), a_pagar: brl(r.payable) })) };
  }),
  read("resultado_por_centro_custo", "Resultado mensal por centro de custo", "finance:read", "Resultado de um mês por centro de custo: emitido (competência) e realizado (caixa). Use para 'quanto cada área/centro deu de resultado'.", z.object({ mes: z.string().regex(/^\d{4}-\d{2}$/, "Use AAAA-MM.").optional() }), async (ctx, a) => {
    const mes = a.mes ?? todayYmd(ctx.timezone).slice(0, 7);
    const rows = await monthlyCostCenterResult(ctx, mes);
    return { mes, centros: rows.map((r) => ({ id: r.id, nome: r.name, emitido_receitas: brl(r.issuedIn), emitido_despesas: brl(r.issuedOut), resultado_competencia: brl(r.issuedNet), recebido: brl(r.received), pago: brl(r.paid), resultado_caixa: brl(r.cashNet) })) };
  }),
  // Honorários
  read("assistente_bpo", "Painel do assistente de BPO financeiro", "finance:read", "Resumo do assistente de BPO: quantos itens aguardam decisão (por tipo), caixa projetado dos próximos 45 dias (e quando fica negativo), honorários em atraso, resultado do mês por competência e imposto estimado. Use para 'como está o financeiro', 'o que preciso resolver no financeiro'.", z.object({}), async (ctx) => {
    const o = await assistantOverview(ctx);
    return { aguardando: o.total, por_tipo: Object.fromEntries(Object.entries(o.counts).map(([k, v]) => [REVIEW_KIND_LABEL[k as keyof typeof REVIEW_KIND_LABEL], v])), caixa: { hoje: brl(o.cash.start), menor_saldo: brl(o.cash.minBalance), fica_negativo_em: o.cash.firstNegative, saldo_em_45_dias: brl(o.cash.endBalance) }, honorarios_em_atraso: { titulos: o.overdueReceivable.count, total: brl(o.overdueReceivable.total) }, mes: { receitas: brl(o.monthRevenue), despesas: brl(o.monthExpense), resultado: brl(o.monthResult) }, imposto_estimado: { regime: o.tax.regime, valor: brl(o.tax.total), aliquota_efetiva_pct: o.tax.effectivePct, aviso: "Estimativa orientativa; confirmar com o contador." } };
  }),
  read("fila_revisao_bpo", "Fila de revisão do assistente de BPO", "finance:read", "Itens que o assistente de BPO propõe e aguardam decisão humana: extrato a classificar, cobranças em atraso (com texto sugerido), lançamentos sem categoria/cliente, NFS-e sem número, possíveis duplicidades, risco de caixa e fechamento do mês. Só leitura: aprovar/recusar é feito na tela do financeiro.", z.object({ tipo: z.enum(["CLASSIFY_STATEMENT_LINE", "OVERDUE_RECEIVABLE", "MISSING_LINK", "MISSING_NFSE", "CASH_RISK", "DUPLICATE_SUSPECT", "PERIOD_BLOCKER"]).optional() }), async (ctx, a) => {
    const items = await listReviewItems(ctx, { kind: a.tipo, status: "PENDING" });
    return { total: items.length, itens: items.slice(0, 25).map((i) => ({ id: i.id, tipo: REVIEW_KIND_LABEL[i.kind], titulo: i.title, valor: brl(i.amount), confianca: i.confidence })) };
  }),
  read("balancete", "Balancete contábil", "finance:read", "Balancete do período por conta contábil (saldo anterior, débitos, créditos, saldo final) e se débitos = créditos. Use para 'balancete', 'razão', 'contabilidade do mês'.", z.object({ de: ymd, ate: ymd }), async (ctx, a) => {
    const r = await trialBalance(ctx, { from: a.de, to: a.ate });
    return { de: brDate(r.from), ate: brDate(r.to), fecha: r.balanced, total_debitos: brl(r.totalDebit), total_creditos: brl(r.totalCredit), contas: r.rows.filter((x) => !x.synthetic).map((x) => ({ conta: `${x.code} ${x.name}`, debitos: brl(x.debit), creditos: brl(x.credit), saldo_final: brl(x.closing) })) };
  }),
  read("dre", "DRE por competência", "finance:read", "Demonstração do resultado do período por competência: receitas e despesas por conta, resultado e margem. Dinheiro de terceiros não entra. Use para 'DRE', 'lucro do mês', 'quanto o escritório deu de resultado'.", z.object({ de: ymd, ate: ymd }), async (ctx, a) => {
    const r = await incomeStatement(ctx, { from: a.de, to: a.ate });
    return { de: brDate(r.from), ate: brDate(r.to), receitas: brl(r.totalRevenue), despesas: brl(r.totalExpense), resultado: brl(r.result), margem_pct: r.margin, contas_receita: r.revenue.map((l) => ({ conta: `${l.code} ${l.name}`, total: brl(l.total) })), contas_despesa: r.expense.map((l) => ({ conta: `${l.code} ${l.name}`, total: brl(l.total) })) };
  }),
  read("balanco_patrimonial", "Balanço patrimonial", "finance:read", "Balanço (ativo, passivo, patrimônio líquido) em uma data, com o resultado acumulado ainda não encerrado.", z.object({ em: ymd }), async (ctx, a) => {
    const r = await balanceSheet(ctx, a.em);
    return { em: brDate(r.asOf), fecha: r.balanced, ativo: brl(r.totalAssets), passivo: brl(r.totalLiabilities), patrimonio_liquido: brl(r.totalEquity), resultado_acumulado: brl(r.accumulatedResult) };
  }),
  read("dinheiro_de_terceiros", "Dinheiro de terceiros (clientes)", "finance:read", "Quanto o escritório guarda de cada cliente (alvarás, depósitos, valores de terceiros), total devido, saldo da conta de terceiros no razão e se os dois conferem. Use para 'quanto tenho do cliente X', 'saldo de terceiros'.", z.object({}), async (ctx) => {
    const r = await thirdPartyOverview(ctx);
    return { total_devido_aos_clientes: brl(r.total), saldo_conta_de_terceiros: brl(r.custodyBank), confere: r.consistent, clientes: r.clients.slice(0, 40).map((c) => ({ cliente: c.name, saldo: brl(c.balance), ultimo_movimento: brDate(c.last) })) };
  }),
  read("fechamento_do_mes", "Conferência de fechamento do mês", "finance:read", "Situação do mês contábil (aberto/fechado) e a lista de conferências do fechamento: o que bloqueia e o que é só aviso.", z.object({ mes: z.string().regex(/^\d{4}-\d{2}$/, "Use AAAA-MM.") }), async (ctx, a) => {
    const r = await periodChecklist(ctx, a.mes);
    return { mes: a.mes, situacao: r.status === "CLOSED" ? "fechado" : "aberto", pode_fechar: r.canClose, conferencias: r.checks.map((c) => ({ item: c.label, ok: c.ok, bloqueia: c.blocker, detalhe: c.detail })) };
  }),
  read("listar_cobrancas_honorarios", "Cobranças Pix/boleto de um lançamento", "finance:read", "Cobranças (Pix ou boleto pelo Asaas) já geradas para um lançamento a receber, com situação e links. Use antes de propor nova cobrança: só pode haver uma pendente por lançamento.", z.object({ entryId: z.uuid() }), async (ctx, a) => {
    await getEntry(ctx, a.entryId);
    const rows = await listFeeCharges(ctx, a.entryId);
    return { cobrancas: rows.map((r) => ({ id: r.id, forma: r.billingType, situacao: r.status, valor: brl(r.value), vencimento: brDate(r.dueDate), link_fatura: r.invoiceUrl, link_boleto: r.boletoUrl, pix_copia_e_cola: r.pixPayload, pago_em: brDate(r.paidAt) })) };
  }),
  read("listar_contratos_honorarios", "Contratos de honorários de êxito", "finance:read", "Contratos de honorários de êxito ativos ou acionados (percentual ou valor fixo), com honorário esperado e total previsto. Filtre por processo.", z.object({ caseId: z.uuid().optional() }), async (ctx, a) => {
    const r = await listFeeContracts(ctx, { caseId: a.caseId });
    return { total_esperado: brl(r.expectedTotal), contratos: r.items.map((c) => ({ id: c.id, titulo: c.title, cliente_id: c.clientId, cliente: c.clientName, processo_id: c.caseId, situacao: c.status, percentual: c.percent?.toString() ?? null, valor_fixo: brl(c.fixedAmount), base_esperada: brl(c.expectedBase), honorario_esperado: brl(c.expected), lancamento_id: c.entryId })) };
  }, (a) => ({ caseId: a.caseId as string | undefined })),
  read("a_faturar", "Honorários a faturar", "finance:read", "Honorários a receber que ainda não estão em nenhuma fatura, agrupados por cliente. Use para montar uma fatura (propor_fatura) com os ids dos lançamentos.", z.object({}), async (ctx) => {
    const groups = await listToBill(ctx);
    return { clientes: groups.map((g) => ({ cliente_id: g.clientId, cliente: g.clientName, total: brl(g.total), lancamentos: g.items.map((i) => ({ id: i.id, descricao: i.description, valor: brl(i.amount), vencimento: brDate(i.dueDate), parcela: i.installment })) })) };
  }),
  read("listar_faturas", "Faturas de honorários", "finance:read", "Faturas emitidas (número, cliente, total, pago e situação ISSUED/PARTIAL/PAID/CANCELED). Até 200 mais recentes.", z.object({ situacao: z.enum(["ISSUED", "PARTIAL", "PAID", "CANCELED", "ALL"]).default("ALL"), limit: z.number().int().min(1).max(100).default(30) }), async (ctx, a) => {
    const rows = await listInvoices(ctx, { state: a.situacao });
    return { total: rows.length, faturas: rows.slice(0, a.limit).map((f) => ({ id: f.id, numero: f.number, cliente_id: f.clientId, cliente: f.clientName, emitida_em: brDate(f.issuedOn), total: brl(f.total), pago: brl(f.paid), situacao: f.state, itens: f.entries.length })) };
  }),
  read("previsao_honorarios", "Previsão de honorários de êxito", "finance:read", "Estimativa de honorários de êxito a receber pelos andamentos dos processos (alvará, acordo, trânsito, sentença), com probabilidade e prazo. É estimativa, não valor devido.", z.object({}), async (ctx) => {
    const r = await feeForecast(ctx);
    return { totais: { ponderado: brl(r.totals.weighted), este_mes: brl(r.totals.thisMonth), carteira: brl(r.totals.pipeline) }, alertas: r.alerts, contratos: r.rows.slice(0, 50).map((x) => ({ contrato_id: x.contractId, titulo: x.title, cliente: x.client, processo_id: x.caseId, processo: x.caseLabel, estagio: x.stageLabel, probabilidade: x.probability, horizonte: x.horizon, honorario: brl(x.fee), ponderado: brl(x.weighted), base: x.baseSource })) };
  }),
  // Intimações e prazos
  read("relogio_intimacao", "Relógio da intimação (ciência e início do prazo)", "cases:read", "Calcula a data da ciência (inclusive tácita, 10 dias do expediente no PJe/eproc), o 1º dia do prazo e se o mesmo ato veio por outra via (DJEN × tribunal) com datas diferentes — nesse caso indica a data mais segura. Use antes de contar um prazo de uma intimação.", z.object({ noticeId: z.uuid() }), async (ctx, a) => {
    const r = await noticeClock(ctx, a.noticeId);
    if (!r) return { disponivel: false, motivo: "Não há relógio para esta publicação (fonte manual ou sem data) ou ela não está visível." };
    const c = r.clock;
    return { disponivel: true, via: c.via, situacao: c.state, data_ciencia: brDate(c.intimationDate), inicio_prazo: brDate(c.startDate), ciencia_tacita_em: brDate(c.tacitDate), dias_para_ciencia_tacita: c.daysToTacit, prazo_do_tribunal: brDate(c.courtDeadline), outra_via: r.twin ? { intimacao_id: r.twin.id, titulo: r.twin.title, data_ciencia: brDate(r.twin.clock.intimationDate), inicio_prazo: brDate(r.twin.clock.startDate) } : null, conflito_de_datas: r.conflict, ciencia_segura: brDate(r.safeIntimation), inicio_seguro: brDate(r.safeStart) };
  }),
  read("dossie_intimacao", "Dossiê de diligência da intimação", "cases:read", "Linha do tempo que prova como o escritório recebeu e tratou uma publicação: disponibilização, captura (com hash e certidão do DJEN), primeira leitura, prazo criado/validado/cumprido e encerramento. Use para comprovar diligência. Só lê; não marca leitura.", z.object({ noticeId: z.uuid() }), async (ctx, a) => {
    const d = await noticeDossier(ctx, a.noticeId);
    return { intimacao: { id: d.notice.id, titulo: d.notice.title, tribunal: d.notice.court, processo_numero: d.notice.caseNumber, processo_id: d.notice.caseId, fonte: d.notice.source, id_oficial: d.notice.officialId, certidao: d.notice.certidao }, etapas: d.steps.map((s) => ({ quando: s.at, titulo: s.title, detalhe: s.detail, quem: s.who, prova: s.proof, link: s.link })), registros_de_auditoria: d.auditCount };
  }),
  read("sugerir_prazo_da_intimacao", "Sugerir prazo a partir da intimação", "inbox:read", "Lê o texto da intimação, identifica o ato (contestação, recurso, manifestação...) e sugere dias, tipo de contagem e a data fatal calculada pela calculadora do sistema (feriados nacionais e forenses, recesso). A data de ciência vem do relógio da intimação ou de dataCiencia. É SUGESTÃO: para criar o prazo use propor_prazo e uma pessoa confere e valida.", z.object({ noticeId: z.uuid(), dataCiencia: ymd.optional() }), async (ctx, a) => {
    const n = await getNotice(ctx, a.noticeId);
    const court = [n.courtCode, n.court].filter(Boolean).join(" ");
    const s = deadlineSuggestion(`${n.title}\n${n.content}`, { court });
    const clock = a.dataCiencia ? null : await noticeClock(ctx, n.id).catch(() => null);
    const ciencia = a.dataCiencia ?? clock?.safeIntimation ?? null;
    const calc = ciencia && s.days && s.countType ? calculateDeadline({ startDate: ciencia, days: s.days, countType: s.countType, forensic: true, court: n.courtCode ?? n.court }) : null;
    return {
      intimacao_id: n.id, processo_id: n.caseId, ato: s.actLabel, tipo_prazo: s.kind, fundamento: s.basis, exigencia: s.requirement, dias: s.days, contagem: s.countType, prazo_lido_no_texto: s.fromText,
      data_ciencia: brDate(ciencia), origem_da_ciencia: a.dataCiencia ? "informada" : clock ? "relógio da intimação" : null,
      data_fatal_sugerida: calc ? calc.dueDate : null, data_fatal_sugerida_br: calc ? brDate(calc.dueDate) : null, memoria_calculo: calc?.note ?? null,
      proximo_passo: calc && n.caseId ? { ferramenta: "propor_prazo", argumentos: { caseId: n.caseId, title: `${s.kind}: ${n.title}`.slice(0, 200), startDate: ciencia, days: s.days, countType: s.countType } } : null,
      aviso: "Sugestão automática por regras. Não cria prazo; o advogado confere e valida.",
    };
  }),
  // Kanban
  read("listar_quadros", "Quadros Kanban", "tasks:read", "Lista os quadros Kanban de gestão do escritório com a quantidade de cartões abertos. Use ver_quadro para colunas e cartões.", z.object({}), async (ctx) => ({ quadros: (await listBoards(ctx)).map((b) => ({ id: b.id, nome: b.name, cartoes_abertos: b.open })) })),
  read("ver_quadro", "Ver quadro Kanban", "tasks:read", "Colunas (ids para mover cartões) e cartões de um quadro, com responsável, prazo e vínculos. Filtra por mês (AAAA-MM), responsável e texto. Cartões de processo sigiloso sem acesso não aparecem.", z.object({ id: z.uuid(), mes: z.string().regex(/^\d{4}-\d{2}$/).optional(), assigneeId: z.uuid().optional(), q: z.string().max(80).optional(), includeClosed: z.boolean().default(false) }), async (ctx, a) => {
    const b = await getBoard(ctx, a.id, { month: a.mes, assigneeId: a.assigneeId, q: a.q, includeClosed: a.includeClosed });
    return { quadro: b.board, colunas: b.columns.map((c) => ({ id: c.id, nome: c.name, concluida: c.isDone, cartoes: b.cards.filter((k) => k.columnId === c.id).slice(0, 100).map((k) => ({ id: k.id, titulo: k.title, responsavel: k.assigneeName, prazo: brDate(k.dueDate), processo_id: k.caseId, processo: k.case?.title ?? null, cliente: k.client?.name ?? null, fechado: Boolean(k.closedAt) })) })), total_cartoes: b.cards.length };
  }),
  // Cálculos
  read("listar_calculos", "Cálculos salvos", "cases:read", "Cálculos salvos (atualização TJSP, atrasados JF, rescisão, trabalhista, prazo) com total. Filtre por processo.", z.object({ caseId: z.uuid().optional(), limit: z.number().int().min(1).max(100).default(30) }), async (ctx, a) => ({ calculos: (await listCalculations(ctx, { caseId: a.caseId, limit: a.limit })).map((c) => ({ id: c.id, tipo: c.kindLabel, titulo: c.title, total: brl(c.total), processo_id: c.caseId, criado_em: brDate(c.createdAt) })) }), (a) => ({ caseId: a.caseId as string | undefined })),
  read("ver_calculo", "Ver cálculo salvo", "cases:read", "Resumo, critérios, avisos e tabelas de um cálculo salvo.", id, async (ctx, a) => {
    const c = await getCalculation(ctx, a.id);
    return { id: c.id, tipo: c.kind, titulo: c.title, total: brl(c.total), processo_id: c.caseId, resumo: c.result.summary, criterios: c.result.criteria, avisos: c.result.warnings, tabelas: c.result.sections.map((s) => ({ titulo: s.title, colunas: s.columns, linhas: s.rows.slice(0, 60), linhas_omitidas: Math.max(0, s.rows.length - 60) })) };
  }),
  read("simular_calculo", "Simular cálculo (sem salvar)", "cases:read", `Executa uma calculadora jurídica SEM salvar e devolve total, resumo e critérios. Tipos: ${CALC_KINDS.join(", ")}. Os campos de 'dados' são os da tela Cálculos (ex.: PRAZO = { actKey: "cpc-contestacao", intimacao: "AAAA-MM-DD" }). Para guardar o resultado use propor_calculo.`, z.object({ kind: z.enum(CALC_KINDS), dados: z.record(z.string(), z.unknown()) }), async (ctx, a) => {
    const { result } = await runCalculation(ctx, a.kind as CalcKind, a.dados);
    return { titulo: result.title, total: brl(result.total), resumo: result.summary, criterios: result.criteria, avisos: result.warnings, tabelas: result.sections.map((s) => ({ titulo: s.title, colunas: s.columns, linhas: s.rows.slice(0, 40), linhas_omitidas: Math.max(0, s.rows.length - 40) })), salvo: false };
  }),
  // Relatórios, jurimetria e horas
  read("relatorio", "Relatório gerencial", "reports:read", "Relatório do período (padrão: últimos 90 dias; máximo 366): prazos (cumpridos no prazo, atrasados), intimacoes, processos, equipe ou financeiro — os mesmos números da tela Relatórios. Exige também a permissão do módulo.", z.object({ tipo: z.enum(["prazos", "intimacoes", "processos", "equipe", "financeiro"]), from: ymd.optional(), to: ymd.optional() }), async (ctx, a) => {
    const p = resolvePeriod(ctx, a.from, a.to);
    const fn = { prazos: deadlinesReport, intimacoes: noticesReport, processos: casesReport, equipe: teamReport, financeiro: financeReport }[a.tipo];
    const r = await fn(ctx, p);
    return { tipo: a.tipo, periodo: { de: brDate(p.from), ate: brDate(p.to) }, dados: r.data, incompleto: r.truncated };
  }),
  read("jurimetria_processo", "Jurimetria do juízo do processo", "cases:read", "Consulta decisões recentes publicadas no DJEN do mesmo tribunal/vara do processo sobre um tema e conta resultados (procedente, improcedente, acordo...). Use para 'como esse juízo decide X'. Exige número CNJ válido. Leitura de fonte pública; pode demorar.", z.object({ caseId: z.uuid(), tema: z.string().trim().min(4).max(80) }), async (ctx, a) => {
    const r = await courtJurimetry(ctx, a.caseId, a.tema);
    return { tribunal: r.court, vara: r.unit, tema: r.theme, periodo: { de: r.from, ate: r.to }, analisadas: r.scanned, relevantes: r.matched, resultados: r.counts, taxa_favoravel: r.favorableRate, recentes: r.recent.slice(0, 10), observacao: r.note };
  }, (a) => ({ caseId: a.caseId as string })),
  read("minhas_horas", "Minhas horas registradas", "tasks:read", "Horas lançadas pela própria pessoa conectada nos últimos N dias (até 200 registros), com total em minutos e por processo.", z.object({ dias: z.number().int().min(1).max(366).default(30) }), async (ctx, a) => {
    const rows = await listMyTime(ctx, a.dias);
    return { dias: a.dias, total_minutos: rows.reduce((n, r) => n + r.minutes, 0), registros: rows.slice(0, 100).map((r) => ({ id: r.id, data: brDate(r.entryDate), minutos: r.minutes, descricao: r.description, processo_id: r.caseId, processo: r.caseTitle })) };
  }),
  // Atendimento
  read("transcrever_audio_chat", "Transcrever áudio do WhatsApp", "whatsapp:read", "Transcreve um áudio recebido no WhatsApp/WhatsApp (id da mensagem em ler_conversa_chat, tipo audio). Usa IA do escritório e consome créditos na primeira vez; depois devolve a transcrição guardada. Exige transcrição ligada nas configurações do WhatsApp.", z.object({ messageId: z.uuid() }), async (ctx, a) => {
    const m = await db.whatsappMessage.findFirst({ where: { id: a.messageId, organizationId: ctx.organizationId, conversation: { OR: [{ caseId: null }, { case: { AND: [{ deletedAt: null }, caseVisibility(ctx)] } }], AND: [conversationVisibility(ctx)] } }, select: { id: true } });
    if (!m) throw new NotFoundError("Mensagem não encontrada.");
    const r = await transcribeMessage(ctx, m.id);
    return { mensagem_id: m.id, transcricao: r.text, ja_existia: r.cached };
  }),
];

// ---------------------------------------------------------------- propostas

function proposalInput(kind: ProposalKind, descriptions: Record<string, string>) {
  const schema = z.toJSONSchema(PROPOSAL_SCHEMAS[kind], { unrepresentable: "any", io: "input" }) as ToolDef["input"];
  for (const k of ["expectedUpdatedAt", "targetTitle", ...FULL_INTERNAL_FIELDS]) delete schema.properties[k];
  if (schema.required) schema.required = schema.required.filter((k) => k in schema.properties);
  for (const [key, description] of Object.entries(descriptions)) if (schema.properties[key]) schema.properties[key] = { ...(schema.properties[key] as object), description };
  return schema;
}

export const propose = (name: string, title: string, kind: ProposalKind, permission: PermissionKey, description: string, fields: Record<string, string> = {}): ToolDef => ({
  name, title, scope: "propose", permission, proposalKind: kind,
  description: `${description} NÃO executa nada: registra uma proposta que uma pessoa precisa confirmar no cartão da conversa ou em RUTE → Propostas.`,
  input: proposalInput(kind, fields), schema: z.record(z.string(), z.unknown()),
  subject: (a) => ({ caseId: typeof a.caseId === "string" && a.caseId ? a.caseId : undefined, clientId: typeof a.clientId === "string" && a.clientId ? a.clientId : undefined }),
  run: async (ctx, a, origin) => createProposal(ctx, { via: origin.via, connection: origin.connection, traceId: origin.traceId }, { kind, payload: a }),
});

const PROPOSALS: ToolDef[] = [
  propose("propor_lancamento", "Propor lançamento financeiro", "FINANCE_ENTRY_CREATE", "finance:write", "Propõe criar conta a receber (RECEIVABLE) ou a pagar (PAYABLE). O valor é o TOTAL; com parcelas > 1 o sistema divide mensalmente a partir do vencimento. Use ids de listar_contas_financeiras/listar_categorias_financeiras/listar_centros_custo, cliente e processo.", { amount: "Valor total: 1500, 1500.50 ou 1.500,50", dueDate: "Vencimento AAAA-MM-DD (1ª parcela)", issueDate: "Emissão AAAA-MM-DD; padrão hoje", type: "FEE (honorários), EXPENSE (despesa) ou OTHER" }),
  propose("propor_pagamento", "Propor registro de pagamento", "FINANCE_PAYMENT", "finance:write", "Propõe dar baixa (total ou parcial) num lançamento: valor pago, data (não futura) e conta que recebeu/pagou. Ação de maior risco: mexe em dinheiro e exige confirmação reforçada. Consulte ver_lancamento antes.", { entryId: "id do lançamento", amount: "valor pago (até o saldo em aberto)", paidOn: "data do pagamento AAAA-MM-DD", accountId: "id da conta (listar_contas_financeiras)", method: "PIX, Transferência, Boleto, Cartão, Dinheiro, Cheque ou Outro" }),
  propose("propor_cancelamento_lancamento", "Propor cancelamento de lançamento", "FINANCE_ENTRY_CANCEL", "finance:manage", "Propõe cancelar um lançamento SEM baixas, com motivo. Com baixas, é preciso estornar antes. Ação de maior risco.", { entryId: "id do lançamento", reason: "motivo do cancelamento" }),
  propose("propor_cobranca_honorario", "Propor cobrança Pix/boleto", "FEE_CHARGE_CREATE", "finance:write", "Propõe gerar cobrança Pix ou boleto (Asaas) do saldo de um honorário a receber com cliente que tenha CPF/CNPJ. A cobrança é enviada ao provedor e chega ao cliente: ação de maior risco. Veja listar_cobrancas_honorarios antes.", { entryId: "id do lançamento a receber", billingType: "PIX ou BOLETO" }),
  propose("propor_fatura", "Propor emissão de fatura", "FEE_INVOICE_ISSUE", "finance:write", "Propõe emitir fatura numerada reunindo honorários a receber de UM cliente (ids vindos de a_faturar). Ação de maior risco.", { clientId: "id do cliente", entryIds: "ids dos lançamentos de honorários desse cliente" }),
  propose("propor_contrato_honorarios", "Propor contrato de honorários de êxito", "FEE_CONTRACT_CREATE", "finance:write", "Propõe cadastrar contrato de êxito: percentual sobre o valor obtido ou valor fixo, ligado a cliente e, se houver, processo. Não cobra nada.", { percent: "percentual, ex.: 30 ou 12.5", fixedAmount: "valor fixo, alternativa ao percentual", expectedBase: "valor-base esperado para a previsão" }),
  propose("propor_atribuicao_intimacao", "Propor distribuição de intimação", "NOTICE_ASSIGN", "inbox:write", "Propõe distribuir uma intimação para um membro com acesso à caixa (ids em listar_equipe). O membro precisa poder ver o processo.", { noticeId: "id da intimação", userId: "id do membro" }),
  propose("propor_vinculo_intimacao", "Propor vínculo de intimação a processo", "NOTICE_LINK_CASE", "inbox:write", "Propõe vincular a intimação a um processo do escritório (ou desvincular com caseId vazio).", { noticeId: "id da intimação", caseId: "id do processo; vazio desvincula" }),
  propose("propor_intimacao_tratada", "Propor marcar intimação como tratada", "NOTICE_PROCESS", "inbox:write", "Propõe encerrar a intimação como tratada (depois de criado o prazo/tarefa). Pode ser reaberta.", { noticeId: "id da intimação" }),
  propose("propor_descarte_intimacao", "Propor descarte de intimação", "NOTICE_DISCARD", "inbox:write", "Propõe descartar intimação irrelevante, com motivo. Não é possível se já gerou prazo ou tarefa. Ação de maior risco: descartar o que importa pode fazer perder prazo.", { noticeId: "id da intimação", reason: "motivo do descarte" }),
  propose("propor_validacao_prazo", "Propor validação de prazo", "DEADLINE_VALIDATE", "deadlines:validate", "Propõe validar um prazo em rascunho (conferência da data fatal). A validação é ato do advogado: só existe como proposta e exige confirmação reforçada.", { deadlineId: "id do prazo" }),
  propose("propor_cumprimento_prazo", "Propor prazo cumprido", "DEADLINE_FULFILL", "deadlines:write", "Propõe marcar um prazo validado como cumprido. Ação de maior risco.", { deadlineId: "id do prazo" }),
  propose("propor_cancelamento_prazo", "Propor cancelamento de prazo", "DEADLINE_CANCEL", "deadlines:write", "Propõe cancelar um prazo (rascunho ou validado). Irreversível pela tela: ação de maior risco.", { deadlineId: "id do prazo" }),
  propose("propor_atualizacao_prazo", "Propor atualização de prazo", "DEADLINE_UPDATE", "deadlines:write", "Propõe alterar título, tipo, data fatal, prazo interno, responsável ou observações de um prazo aberto, preservando o resto. Mudar a data fatal de um prazo validado desfaz a validação. Ação de maior risco.", { deadlineId: "id do prazo", dueDate: "nova data fatal AAAA-MM-DD", internalDueDate: "prazo interno AAAA-MM-DD (não pode passar da data fatal)", responsibleId: "id do responsável; vazio remove" }),
  propose("propor_cartao", "Propor cartão no Kanban", "CARD_CREATE", "tasks:write", "Propõe criar cartão num quadro Kanban (ids em listar_quadros/ver_quadro). Sem coluna, entra na primeira.", { boardId: "id do quadro", columnId: "id da coluna; vazio = primeira", dueDate: "AAAA-MM-DD" }),
  propose("propor_movimento_cartao", "Propor mover cartão", "CARD_MOVE", "tasks:write", "Propõe mover cartão para outra coluna do mesmo quadro (ids em ver_quadro). Coluna de concluídos fecha o cartão.", { cardId: "id do cartão", columnId: "id da coluna de destino" }),
  propose("propor_atualizacao_cartao", "Propor atualização de cartão", "CARD_UPDATE", "tasks:write", "Propõe alterar título, descrição, responsável ou prazo de um cartão, preservando o resto.", { cardId: "id do cartão" }),
  propose("propor_etapa_oportunidade", "Propor etapa da oportunidade", "LEAD_STAGE", "crm:write", "Propõe mover a oportunidade entre etapas abertas: NEW, CONTACTED, MEETING, PROPOSAL. Ganho é por conversão; perda com motivo.", { leadId: "id da oportunidade" }),
  propose("propor_perda_oportunidade", "Propor oportunidade perdida", "LEAD_LOST", "crm:write", "Propõe encerrar a oportunidade como perdida, com motivo. Pode ser reaberta depois.", { leadId: "id da oportunidade", reason: "motivo da perda" }),
  propose("propor_atividade_oportunidade", "Propor registro de contato", "LEAD_ACTIVITY", "crm:write", "Propõe registrar anotação, ligação, e-mail ou reunião no histórico da oportunidade. Não envia nada ao contato.", { leadId: "id da oportunidade", kind: "NOTE, CALL, EMAIL ou MEETING", body: "o que aconteceu" }),
  propose("propor_conversao_oportunidade", "Propor conversão em cliente", "LEAD_CONVERT", "crm:write", "Propõe converter a oportunidade em cliente ativo (ganho), ou vincular a cliente existente. Dispara automações de ganho. Ação de maior risco.", { leadId: "id da oportunidade", document: "CPF/CNPJ opcional", existingClientId: "id de cliente ativo existente (opcional)" }),
  propose("propor_documento_de_modelo", "Propor documento a partir de modelo", "DOCUMENT_FROM_TEMPLATE", "documents:write", "Propõe gerar um .docx do modelo (listar_modelos_documento) preenchido com os dados do processo OU do cliente, guardado nos documentos dele.", { templateId: "id do modelo", caseId: "id do processo (ou clientId)", clientId: "id do cliente (ou caseId)", title: "nome do documento; padrão: nome do modelo" }),
  propose("propor_calculo", "Propor salvar cálculo", "CALCULATION_SAVE", "cases:write", "Propõe salvar um cálculo (o servidor recalcula com os mesmos dados de simular_calculo), opcionalmente ligado a processo.", { kind: `tipo: ${CALC_KINDS.join(", ")}`, dados: "mesmos dados usados em simular_calculo", caseId: "id do processo (opcional)" }),
  propose("propor_contato_cliente", "Propor contato do cliente", "CLIENT_CONTACT_ADD", "clients:write", "Propõe adicionar pessoa de contato ao cliente (nome, cargo, e-mail, telefone). Não invente dados.", { clientId: "id do cliente", phone: "DDD + número" }),
  propose("propor_arquivamento_cliente", "Propor exclusão de cliente", "CLIENT_ARCHIVE", "clients:delete", "Propõe arquivar (excluir logicamente) um cliente sem processos em andamento. Ação de maior risco.", { clientId: "id do cliente" }),
  propose("propor_exclusao_tarefa", "Propor exclusão de tarefa", "TASK_DELETE", "tasks:write", "Propõe excluir uma tarefa. Para encerrar sem excluir, prefira propor_situacao_tarefa (DONE ou CANCELED). Ação de maior risco.", { taskId: "id da tarefa" }),
  propose("propor_mensagem_cliente", "Propor mensagem de WhatsApp ao cliente", "CLIENT_MESSAGE", "whatsapp:write", "Propõe enviar uma mensagem de WhatsApp a um cliente pelo número do escritório (até 1000 caracteres). NUNCA sai sem uma pessoa ler e aprovar; não existe envio direto. Vale a janela de 24 horas do WhatsApp.", { clientId: "id do cliente", caseId: "id do processo relacionado (opcional)", text: "texto da mensagem, em português claro" }),
];

export const FULL_TOOLS: ToolDef[] = [...READS, ...PROPOSALS];
