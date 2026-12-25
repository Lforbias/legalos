---
name: legalos-cliente-novo
description: Cadastra um cliente novo no LegalOS com os próximos passos. Use quando pedirem "cadastra esse cliente" ou "cliente novo" no LegalOS (não no Astrea).
---
1. `buscar_clientes` pelo nome antes, para não duplicar. Se existir, proponha `propor_atualizacao_cliente`.
2. Pergunte o que faltar: tipo, CPF ou CNPJ, telefone, e-mail, endereço. Não invente dado.
3. `propor_cliente`. Avise que só vale depois de aprovado em RUTE → Propostas.
4. Depois de aprovado (`ver_proposta`), ofereça: `propor_tarefa` de documentos pendentes, `propor_compromisso` e, havendo PDF guardado, `propor_assinatura`.
5. Para anexar arquivo use `link_para_anexar` e entregue o link à pessoa.
