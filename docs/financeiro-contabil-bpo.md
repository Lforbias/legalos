# Financeiro & Contábil — razão de partida dobrada e assistente de BPO

Camada contábil e de BPO por cima do financeiro gerencial (lançamentos a pagar/receber, baixas, conciliação).

## Como funciona

- **O gerencial continua sendo a fonte da verdade do dia a dia.** `FinanceEntry` (títulos) e `FinancePayment` (baixas) não mudaram.
- **O razão é derivado, por competência.** A emissão de um título gera receita/despesa e contas a receber/pagar; a baixa move o banco. `syncLedger` (em `src/server/services/ledger.service.ts`) compara o gerencial com o razão e acerta a diferença; roda sozinho ao abrir relatórios, no fechamento e na rotina do assistente, e não faz nada quando o gerencial não mudou.
- **Mês aberto**: edição/cancelamento troca o lançamento contábil. **Mês fechado**: nunca é alterado; a correção entra como estorno no mês corrente.
- **Dinheiro de terceiros** (alvará, depósito, valor do cliente) é lançado direto no razão em contas segregadas (`1.1.2` conta de terceiros e `2.1.2` obrigação com clientes), com o cliente em cada linha. Nunca entra na DRE. Repasse não passa do saldo do cliente. Reter honorários cria o título e a baixa no gerencial.
- **Plano de contas** padrão para escritório de advocacia (`src/lib/finance/chart.ts`), criado sob demanda, com uma conta contábil por conta bancária. Categorias do financeiro caem em contas de despesa/receita pelo nome (aluguel, software, custas, êxito…) ou por mapeamento explícito (tela Contabilidade → Plano de contas).

## Integridade no banco (migration `20270220000000_contabil_bpo`)

- Gatilho adiado: todo lançamento contábil fecha (débitos = créditos) ao final da transação.
- Gatilho de trava: mês `CLOSED` em `accounting_periods` recusa criar, alterar ou apagar lançamentos/linhas daquele mês — mesmo por SQL direto.
- Fechar exige: mês encerrado, balancete fechando, extrato conciliado e fila do assistente sem pendência de classificação. Avisos (não bloqueiam): mês anterior aberto, lançamentos sem categoria, honorários sem cliente, NFS-e sem número. Reabrir só do mais recente para o mais antigo, com motivo, na auditoria.
- No gerencial, criar título ou dar baixa em mês fechado é recusado; editar valor/data/categoria/vínculos de título de mês fechado também.

## Assistente de BPO (`src/server/services/bpo.service.ts`)

Rotina **diária** (extrato, categoria/cliente faltando, duplicidades, cobranças), **semanal** (+ NFS-e e risco de caixa) e **mensal** (+ lembrete de fechar o mês anterior depois do dia 5). Cada apontamento vira um `ReviewItem` único (`dedupeKey`), e some sozinho quando o motivo deixa de existir. **Nada é lançado, cancelado ou cobrado sem a decisão de uma pessoa.**

- *Extrato*: casa a linha com título em aberto (confiança 92/85/68) ou propõe lançar com categoria sugerida. Aprovar uma saída exige a categoria. Cada aprovação ensina uma `ClassificationRule` (padrão do texto → categoria/centro/cliente); "aprovar os de alta confiança" só pega ≥ 90.
- *Cobrança em atraso*: texto sugerido em três tons (amigável, firme, final). Escalona de faixa a 30 e 60 dias. O assistente não envia nada.
- *Caixa*: projeta 45 dias (saldo das contas + a receber a vencer − a pagar; vencidos a receber não contam) e avisa o primeiro dia negativo.
- *Imposto do mês*: **estimativa** (Simples Anexo IV ou Lucro Presumido com ISS informado). Não substitui o contador.
- Rotinas por escritório: `POST /api/cron/bpo` (`Authorization: Bearer $CRON_SECRET`), 1×/dia de manhã. Sem parâmetro: dia 1 = mensal, domingo = semanal, demais = diária. `?cadence=DAILY|WEEKLY|MONTHLY` força.
- Extrato depende de `LEGALOS_FIN_CONCILIACAO=1` (mesma trava da conciliação).
- Rute/MCP (somente leitura): `assistente_bpo`, `fila_revisao_bpo`, `balancete`, `dre`, `balanco_patrimonial`, `dinheiro_de_terceiros`, `fechamento_do_mes`.

## Telas (menu Financeiro & Contábil)

`/financeiro/assistente` · `/financeiro/contabil` (balancete, DRE, balanço, rentabilidade, razão, plano de contas) · `/financeiro/fechamento` (+ `GET /api/financeiro/pacote-contador?mes=AAAA-MM`, ZIP de CSVs: diário, balancete, DRE e títulos em aberto) · `/financeiro/terceiros`.

## O que ainda NÃO existe (próximas etapas)

- Open Finance (Pluggy/Belvo): hoje a entrada automática é o extrato Itaú e CSV.
- Emissão de NFS-e por provedor (ex.: Focus NFe): hoje só se registra o número da nota emitida fora.
- Folha, pró-labore e distribuição de lucros como rotinas próprias (as contas existem no plano).
- Integração direta com o sistema do contador (Domínio, Alterdata, Omie): hoje é o pacote CSV.
- IA (LLM) no classificador: hoje é regra aprendida + histórico + nome da categoria, deliberadamente explicável. Um LLM pode entrar só como fallback para confiança baixa.
- Validação com dados reais do escritório e conferência de alíquotas por contador antes de confiar nas estimativas.
