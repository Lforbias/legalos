# OGA — Atendimento integrado ao cliente

Registro: 2026-10-30. Origem: demanda do usuário após reunião com a Dra. Talita.

**Estado: demanda registrada. Não representa funcionalidade implementada, testada ou publicada.** OGA é a marcação recebida no pedido, sem expansão da sigla definida.

## Objetivo

Resolver o gargalo de suporte e pós-venda do escritório: reunir conversas, casos/processos e documentos para responder ao cliente com contexto e reduzir trocas de tela. Captação de leads não é o foco desta entrega.

## Escopo e critérios de aceite

### 1. WhatsApp na tela do caso/processo — OGA

- Mostrar conversas vinculadas e últimas mensagens em painel lateral, com data, horário e responsável.
- Permitir abrir o atendimento e responder conforme as permissões e as regras do canal.
- Distinguir conversa do cliente de conversa vinculada especificamente ao caso/processo selecionado.
- Aceite: acessar um processo mostra o histórico autorizado correspondente; ausência de conversa, carregamento e falha têm estados claros, sem histórico inventado.

### 2. Solicitação rápida de documentos — OGA

- Solicitar documento específico ou checklist pela tela de atendimento ou do caso/processo, sem perder o contexto.
- Revisar destinatário, texto e vínculo antes de confirmar o envio.
- Registrar documento solicitado, responsável, data e situação da pendência.
- Aceite: envio confirmado cria uma solicitação rastreável; falha de envio não aparece como entrega concluída. Respeitar janela de atendimento e modelos aprovados do WhatsApp quando exigidos.

### 3. Recebimento, download e salvamento — OGA

- Permitir baixar o anexo recebido e salvá-lo no acervo/pasta do cliente e no caso/processo escolhido.
- Associar o arquivo à solicitação pendente, com confirmação da equipe.
- Preservar origem, mensagem, nome, tipo, data e autor do salvamento; evitar duplicação acidental por repetição do clique.
- Separar os estados solicitado, recebido, em conferência e validado/rejeitado. Arquivo recebido não conclui automaticamente a conferência.
- Aceite: documento salvo pode ser aberto na pasta correta; erro ou arquivo indisponível permite tentar novamente sem indicar sucesso falso. Aplicar limites e validações de upload existentes.

### 4. Painel dedicado de atendimento — OGA

- Reunir conversas com filtros de precisa de resposta, em atendimento, aguardando cliente e encerrados, conciliando os estados já existentes.
- Exibir responsável, última interação, tempo de espera e pendências de documentos.
- Aceite: responder, atribuir ou encerrar atualiza lista e contexto; não confundir aguardando cliente com aguardando resposta da equipe.

### 5. Alternância de clientes com contexto — OGA

- Selecionar uma conversa atualiza o contexto lateral: cliente, casos/processos, tarefas, agenda e documentos autorizados.
- Um cliente pode ter vários casos e processos. Oferecer seleção explícita e destacar o vínculo atual, sem escolher arbitrariamente um processo.
- Preservar rascunhos por conversa e impedir que resposta/anexo sejam enviados ao destinatário anterior após a troca.
- Evitar exibir resposta atrasada de uma consulta no contexto de outro cliente; mostrar carregamento quando necessário.
- Aceite: alternar entre dois clientes e entre dois processos do mesmo cliente mantém histórico, rascunhos e anexos corretamente separados.

### 6. Suporte e pós-venda como prioridade — OGA

- Organizar a experiência em torno de retorno ao cliente, documentos pendentes e continuidade do atendimento.
- Destacar atendimentos sem resposta e sem responsável, permitindo acompanhamento pela coordenação conforme permissões.
- Aceite: a equipe consegue identificar uma pendência, consultar o caso, responder e registrar o próximo passo no mesmo fluxo, sem depender do funil comercial.

## Regras comuns

- Respeitar isolamento entre escritórios, permissões de atendimento e acesso a casos/processos sigilosos em todas as consultas e ações.
- Aproveitar serviços existentes de Chat, clientes, casos/processos e documentos após auditoria do código. Não criar uma segunda fonte de dados concorrente.
- Nenhuma mensagem é enviada ao cliente sem confirmação humana nesta entrega.
- Não reativar o Box. Este fluxo deve funcionar com os dados internos e o WhatsApp disponíveis, independentemente de integração judicial.
- Quando o Box voltar, poderá alimentar o contexto com movimentações, origem e horário da última sincronização, após validação própria. Essa integração futura não faz parte do aceite inicial.
- RUTE e agentes autônomos são evolução posterior; não são dependência desta demanda de seis itens.

## Sequência de implementação

1. Auditar vínculos e componentes existentes; registrar lacunas reais.
2. Integrar caixa de atendimento e contexto com seleção de caso/processo e proteção de rascunhos.
3. Expor o atendimento na tela de caso/processo usando os mesmos serviços.
4. Completar solicitação, recebimento, conferência e salvamento de documentos.
5. Validar permissões, isolamento, erros, troca rápida de clientes e fluxo completo com anexos antes de publicar.

## Cenários mínimos de validação

- Cliente com dois processos e um caso administrativo: escolher vínculo e salvar documento no local certo.
- Dois atendentes: atribuição e situação coerentes entre as telas.
- Troca de conversa durante carregamento e com rascunho/anexo: nenhum envio ou dado no cliente errado.
- Contato sem cliente ou sem processo vinculado: oferecer associação explícita, sem criar vínculo por suposição.
- Falha no envio ou no salvamento: manter pendência e permitir recuperação sem duplicação.
- Usuário sem acesso ao processo e usuário de outro escritório: impedir consulta, download e associação indevidos.
