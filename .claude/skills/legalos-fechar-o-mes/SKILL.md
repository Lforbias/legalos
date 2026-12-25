---
name: legalos-fechar-o-mes
description: Revisa o financeiro do mês no LegalOS. Use quando pedirem "fechamento do mês", "como está o financeiro" ou "quem está devendo".
---
1. `resumo_financeiro`, `inadimplencia` e `buscar_lancamentos` (vencidos e a vencer no mês).
2. Entregue: recebido, pago, a receber, a pagar, vencidos por faixa e os maiores devedores. Valores em R$.
3. Aponte o que precisa de decisão. Lançamento novo só por `propor_lancamento`; cobrança a cliente só por `propor_mensagem_cliente`.
4. Não some listas limitadas: use os totais das ferramentas.
