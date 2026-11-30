# FLUXO BOX — histórico completo, estado do trabalho e pretensão do produto

**Documento de continuidade do projeto LegalOS**
**Compilado em:** 29 de novembro de 2026
**Repositório local:** `/Users/luizfelipedeoliveirarowederbernardes/Downloads/legalos`
**Propósito:** registrar, num único lugar, a evolução do Box, os experimentos já feitos, a arquitetura em discussão, os arquivos e diretórios envolvidos, o estado real conhecido e, acima de tudo, a experiência final que o usuário quer entregar ao cliente da LegalOS.

---

## 1. Resumo executivo

O trabalho do **FLUXO BOX** passou por tentativas de reconstrução do Box antigo, desenho de arquitetura, criação de um laboratório judicial local, consultas reais ao TJSP/eproc, construção de um contrato de ingestão no LegalOS e integração inicial de jobs. A dificuldade recorrente não foi apenas “fazer o robô funcionar”: foi manter ambientes separados, autenticação manual, sessão do tribunal, worker, API, ingestão no escritório correto, transferência dos documentos e atualização da interface todos ligados ao mesmo fluxo.

A intenção final do usuário é uma experiência de produto dentro do LegalOS. O cliente deve entrar na plataforma, escolher os tribunais que quer usar, configurar a autenticação exigida por cada tribunal — certificado digital, OTP e leitura do QR Code quando aplicável — e então abrir sua carteira/acervo para ver os processos, as movimentações mais recentes e os documentos dos autos. A integração precisa trabalhar dentro dos processos do escritório, com atualizações incrementais, sem exigir que o cliente opere um laboratório técnico separado ou repita manualmente uma cadeia de ferramentas.

O recorte de primeira entrega acordado nos documentos do projeto é **TJSP/eproc, um escritório piloto, somente leitura, com eventos e documentos**. Peticionamento e ampliação para todos os tribunais ficam fora desse primeiro aceite. O usuário enfatizou que quer avançar até uma versão utilizável pelo cliente, não permanecer indefinidamente aperfeiçoando o worker isolado.

### Situação resumida em 29/11/2026

| Área | Estado conhecido |
|---|---|
| Laboratório Box | Existe em `box-lab-ui/`; tem API local, adaptador Playwright TJSP/eproc, fila local durável e arquivos de sessão/dados locais cifrados. É ferramenta de validação, ainda não o fluxo normal do cliente. |
| Login no produto | Existe cadastro de certificado A1 e chave TOTP/OTP cifrada, com fluxo de conexão eproc no LegalOS. A imagem do QR do autenticador pode ser lida no navegador para obter o segredo TOTP. |
| Consulta judicial real | TJSP/eproc foi consultado em sessões reais. Há registros distintos de teste; detalhes e limitações estão na cronologia abaixo. |
| Ingestão LegalOS | Existem rotas e serviços para receber eventos, manifestos e binários de documentos, com validação e idempotência. A integração já percorreu partes importantes do caminho, mas houve bloqueios operacionais e de vínculo ao processo. |
| Fila por processo | Há um corte de jobs persistidos no LegalOS e botão no detalhe do processo para sincronizar TJSP/eproc, além do worker Box Lab capaz de consumir jobs quando configurado. O runtime ainda depende de sessão e ambiente locais. |
| Descoberta do acervo | Foi criado no trabalho mais recente um primeiro fluxo TJSP/eproc 1º grau para descobrir números do acervo e criar processos no LegalOS sem duplicar números existentes. |
| Atualizações/documentos de todos os processos | Ainda não estão entregues como sincronização automática completa da carteira no LegalOS. A captura de eventos/anexos existe em partes do adaptador e do contrato; falta fechar a jornada integrada e recorrente para o cliente. |
| Publicação | O trabalho recente está local. Não foi publicado nem validado com o novo fluxo em produção. |
| Teste local nesta sessão | A tentativa de abrir a tela local falhou porque o ambiente de execução bloqueou o bind do servidor (`EPERM` na porta 3000). A porta 4174 encontrada estava respondendo a outro serviço e não era a interface LegalOS. |

---

## 2. O que o usuário pretende entregar

### A experiência desejada, do ponto de vista do cliente

1. O cliente entra no LegalOS do próprio escritório.
2. Escolhe os tribunais e graus que deseja conectar.
3. Informa e autoriza os dados de autenticação exigidos pelo portal. Quando o tribunal exigir certificado digital, usa o certificado apropriado; quando houver OTP/2FA, configura a chave do autenticador ou lê o QR Code no fluxo seguro.
4. O sistema valida a conexão e mostra claramente se ela está pronta, aguardando uma ação humana, sincronizando ou com erro.
5. O cliente abre sua carteira/acervo no LegalOS e encontra os processos abrangidos pela conexão.
6. Dentro de cada processo, vê as últimas atualizações e os eventos/movimentações do tribunal, com data, identificação de origem e ligação ao processo correto.
7. Também encontra os documentos dos autos vinculados aos eventos e ao processo, com estado visível quando um arquivo estiver pendente, indisponível ou tiver falhado.
8. As próximas sincronizações atualizam o mesmo processo de forma incremental: sem duplicar eventos, documentos ou versões; sem apagar o que já foi capturado; e sem chamar um resultado parcial de completo.

### Princípios de produto definidos pelo histórico

- **O cliente usa o LegalOS como produto principal.** O Box Lab separado é uma ferramenta de desenvolvimento, teste e suporte; não pode ser o fluxo operacional obrigatório do escritório.
- **A experiência deve ser compreensível e humana.** O cliente precisa saber o que está conectado, qual tribunal está sendo consultado, o que foi atualizado, o que falta e se é necessária alguma ação.
- **O resultado vive no processo certo.** A conexão, o job, os eventos e os documentos têm que respeitar escritório, usuário, processo e permissões. Não se deve criar processo fictício ou exigir cadastro manual como desvio para contornar uma falha de vínculo da integração.
- **Somente leitura no primeiro recorte.** Consultar processos, ler movimentações e baixar documentos. Não peticionar nem modificar conteúdo no tribunal.
- **Sem prometer acesso universal.** Um portal listado no catálogo, um login bem-sucedido ou um teste simulado não significam que a consulta de autos e documentos esteja homologada naquele tribunal.
- **Autenticação legítima e assistida quando necessária.** Expiração de sessão, OTP, captcha ou confirmação adicional podem exigir o usuário. O sistema deve pedir reautenticação e retomar o fluxo; não deve prometer login permanente nem contornar controles do tribunal.
- **Idempotência e cobertura explícita.** Nova execução não deve duplicar eventos/arquivos; documentos pendentes e erros devem continuar identificáveis e retentáveis.
- **Cofre e isolamento.** Certificado, senha, OTP-seed e cookies/sessão não devem aparecer em logs, eventos, payloads comuns, screenshots ou repositório. O runtime deve ser isolado por escritório/conexão.

> Em uma mensagem do usuário, a frase terminou literalmente em “e apareça a As...”. Como o trecho está truncado, este documento não presume o que “As” significava. O restante da intenção sobre processos, atualizações e documentos foi confirmado em mensagens posteriores.

---

## 3. Linha do tempo do FLUXO BOX

### 29–31/10/2026 — retirar o Box antigo e redesenhar a integração

- O Box antigo foi considerado fora do ar e foi pedida a desativação/remoção do fluxo legado para reconstruir uma versão nova.
- O escopo foi progressivamente restringido: primeiro resolver a integração judicial; integrar ao LegalOS e à API; homologar motores e operações antes de declarar qualquer tribunal funcional.
- Apareceram as propostas Box 3.0: cofre separado de credenciais; gerenciador de conexões; fila e jobs; motores/adaptadores por sistema; processador de resultados que normaliza, deduplica, audita e atualiza módulos do LegalOS.
- Foi discutido o uso de API autorizada, conector local e operação assistida, conforme o tribunal. A orientação era seguir o que já funciona e provar adaptadores concretos antes de desenvolver uma camada ampla.
- DJEN e DataJud foram tratados como fontes de informação pública que não substituem os autos integrais autenticados. MNI/PJe depende de acesso e habilitação específicas.

### 10–11/11/2026 — Box 9.0 e laboratório externo

- Foi definido um MVP externo de teste separado do site, com PJe e eproc como motores prioritários, logs por tribunal, relatório de erros e execução local.
- O objetivo era começar pela interface e pela API que recebe solicitações padronizadas, deixando explícito que “pedido recebido” não significa “consulta já executada”.
- No desenho de chamadas, o usuário escolhia tribunal, operação e número CNJ; o modo era somente leitura. O PJe apareceu em modo simulado, e o eproc/TJSP teria uma sessão de navegador autenticada.
- Estados como `waiting_adapter`, `simulated`, `succeeded`, `awaiting_human`, `failed` e `interrupted` serviram para separar simulação, execução real e necessidade de ação humana.

### 21–22/11/2026 — primeira prova real de TJSP/eproc e limites dos documentos

- O formulário de pedido padronizado tinha seleção de tribunal e operação, número do processo e aviso de modo somente leitura. O adaptador mock devolvia resultado simulado, que não comprovava consulta real.
- Para TJSP/eproc foi usado o processo `4013829-85.2025.8.26.0007`.
- O portal real retornou dados processuais, entre eles classe, competência, data de distribuição, estado e unidade judicial, além de eventos/movimentações reais. Foram observados eventos como publicação no Diário, decisão interlocutória, petição de perito, audiência designada e intimação eletrônica.
- Foi iniciada uma retrocarga de documentos históricos, com progresso/pendências por lote. Houve captura de arquivos, mas também falha de conteúdo não PDF válido em uma resposta; a falha foi associada a um documento/evento específico, sem motivo para declarar que o histórico inteiro estava completo.
- O usuário orientou capturar novos documentos nas pesquisas seguintes e continuar trazendo documentos históricos nas sincronizações. Pediu para não fazer uma consulta específica de autos naquele momento.
- O processo mostrou a diferença essencial entre “login confirmado”, “metadados do painel lidos”, “movimentações consultadas” e “todos os documentos dos autos baixados”. Cada etapa precisa de evidência própria.

### 23–27/11/2026 — contrato comum, ingestão no LegalOS e arquitetura implementável

- Foram preparados o contrato de sincronização e as rotas de ingestão do LegalOS para eventos, manifestos de documento e transferência de arquivos binários.
- A ingestão valida o contrato, o processo/tenant e a identidade dos eventos; faz upsert dos eventos por chave externa; registra recibos de sincronização, cobertura e estado de cada documento.
- A transferência de documento é separada da ingestão dos metadados. O LegalOS valida tamanho, conteúdo, tipo e SHA-256 antes de salvar `Document`/`DocumentVersion` e vincular o arquivo ao evento.
- O Box Lab passou a ter envio manual/automático de resultados e heartbeat ao LegalOS, mediante URL e chave dedicada no processo do runtime. A normalização preserva falhas em vez de convertê-las em sucesso total.
- Em 24/11, um recibo de teste de `boxreq_2a4f9613-1441-4963-8c74-0e19abf043c0` continha 74 eventos e 63 documentos; 9 foram salvos e 54 falharam. A resposta do eproc era HTTP 200 com `application/pdf`, mas o corpo aparentava HTML de 601 bytes. A consulta não deve ser repetida apenas para refazer o teste; deve-se retomar os documentos pendentes quando a sessão/rede estiver disponível.
- Em 27/11, a instância local registrava 365 pedidos: 353 concluídos, 6 falhos, 1 interrompido, 2 aguardando adaptador e 2 simulados. A interface estava disponível em `127.0.0.1:4173`, e a API em `127.0.0.1:4174` naquele checkpoint.
- Ainda em 27/11, a sessão eproc foi observada como `page_not_recognized`/`login_required` depois de timeout ou erro de rede do portal; a configuração do processo Node ativo não tinha `LEGALOS_API_URL` nem `LEGALOS_API_KEY`, portanto não havia heartbeat/ingestão automática naquela instância.
- A arquitetura implementável v1 definiu o fluxo: LegalOS → API/jobs persistidos → worker isolado por conexão → TJSP/eproc somente leitura → ingestão autenticada no LegalOS.
- O piloto v1 é um escritório, TJSP/eproc e consulta de processo, eventos e documentos. A sessão inicial pode exigir login assistido; a reautenticação deve interromper somente a conexão afetada e permitir retomar o job.

### 29/11/2026 — notificações repetidas e worker local

- O usuário relatou repetição no terminal destas mensagens: “Worker de jobs do LegalOS indisponível (TypeError)” e “Heartbeat do Box Lab não entregue ao LegalOS (TypeError)”.
- O diagnóstico registrado foi que o LegalOS estava parado enquanto o Box Lab continuava consultando a fila em intervalos curtos (cerca de 4 segundos) e enviando heartbeat a cada minuto. Quando o LegalOS voltou em `localhost:3001`, o heartbeat respondeu HTTP 200, a sessão eproc foi reconhecida como autenticada e o worker apareceu pronto.
- A intenção da correção foi eliminar uma enxurrada de avisos idênticos sem esconder indisponibilidade: retentativas com intervalo progressivo e deduplicação/backoff para alertas repetidos, mais indicação explícita de saúde do worker.
- O Box Lab ganhou um worker de jobs que consome jobs da fila persistida, encaminha o `caseId` do processo solicitado e retenta falhas transitórias com limite. O status `partial` é preservado quando os documentos não completam; não se marca a retrocarga como sucesso completo sem comprovação.
- A tela de Integrações e a página administrativa foram planejadas/alteradas para mostrar estado do runtime, última batida, sessão, envio automático e atividade recente. O heartbeat não deve transportar segredo, certificado, cookie ou conteúdo processual.

### 29/11/2026 — consultas reais registradas e distinção entre os processos de teste

Existem **dois registros distintos** de processo nos materiais recuperados; os números e resultados não devem ser fundidos num só teste:

| Processo CNJ | Resultado registrado | Limite conhecido |
|---|---|---|
| `4013829-85.2025.8.26.0007` | O histórico local descreve, em 29/11, sessão TJSP/eproc autenticada e consulta incremental com 76 eventos e 64 documentos marcados como salvos localmente; não havia itens novos naquela consulta incremental. O mesmo processo teve consulta anterior e problema de formato de um documento, conforme o checkpoint de 21–22/11. | Essa confirmação local não prova, por si só, que todos os dados foram persistidos no escritório LegalOS correto. |
| `4005098-94.2025.8.26.0009` | Registro de conversa mais recente descreve fluxo integrado validado com 59 eventos e 14 documentos transferidos, sem falha de transferência nessa execução. | A retrocarga ainda estava incompleta, havia anexos pendentes e apareceu HTTP 503. Portanto, não se deve chamar o histórico integral de concluído. |

Também houve um problema de integração detectado no envio manual de um recibo: o laboratório tentava localizar o processo pelo CNJ dentro do escritório associado à chave, mas o processo não estava cadastrado/visível naquele tenant. O usuário explicitou que o caminho de produto correto é o LegalOS passar o processo selecionado (`caseId`) ao job e receber os resultados de volta nesse mesmo processo. Não criar processo fictício nem pedir ao cliente que faça um cadastro artificial para contornar a integração.

### 29/11/2026 — importação inicial do acervo integrada ao login eproc

No trabalho mais recente deste ciclo, foi implementado localmente um primeiro corte integrado para **TJSP/eproc de 1º grau**:

- Na Central de Conexões, uma conexão eproc já validada pode iniciar “Importar acervo no LegalOS”.
- O worker usa a autenticação eproc já cadastrada, abre a relação de processos e lê números CNJ, com limite de páginas, verificação de paginação e validação do dígito CNJ.
- Os processos novos são criados na organização associada à conexão, com responsável e registro de origem. Processos existentes não são duplicados nem sobrescritos.
- A cobertura fica explicitamente completa ou parcial. O processo não é apresentado como acervo integral se a paginação não pôde ser confirmada.
- Esta fatia usa os serviços/robô do LegalOS e a fila de jobs existente; ela não reativa o Box antigo globalmente.
- `npm run typecheck` e ESLint direcionado aos arquivos alterados passaram.
- O servidor local não foi aberto nesta sessão: `next dev` recebeu `EPERM` ao tentar escutar a porta 3000; a porta 4174 verificada pertencia a outro serviço; a interface do Terminal do sistema não pôde ser controlada pelo ambiente de execução.
- O código e a nova migration permanecem locais. Não houve deploy nem teste real deste fluxo de importação de acervo nesta sessão.

---

## 4. Arquitetura e fronteiras

### Box Lab local (ferramenta de laboratório)

O Box Lab local é uma API Node e uma interface estática. No fluxo documentado, usa uma sessão dedicada do navegador para TJSP/eproc e consulta de leitura. O PJe aparece como simulação em alguns experimentos. As sessões e os arquivos locais de estado não são a base de dados oficial do cliente; o LegalOS deve receber e persistir os resultados.

Diretórios locais de referência no ambiente documentado:

- Repositório: `/Users/luizfelipedeoliveirarowederbernardes/Downloads/legalos/box-lab-ui/`
- Dados e snapshots cifrados: `~/.legalos-box-lab/`
- Perfil persistente do navegador eproc: `~/.legalos-box-lab/eproc-profile/`
- Interface de laboratório: `http://127.0.0.1:4173/` (em checkpoints de 27/11)
- API local do laboratório: `http://127.0.0.1:4174/` (em checkpoints de 27/11)
- A interface e a API são processos diferentes. A porta 4174 não deve ser presumida como a página do LegalOS.

### LegalOS (produto do escritório)

O LegalOS deve ser a tela em que o cliente configura conexão, acompanha execução e consulta processo/evento/documento. O backend mantém tenant, permissões, registros do processo, recibos, jobs e conteúdo final. Credenciais são abertas apenas pelo worker autorizado e os resultados entram no processo certo por ingestão validada.

### Fluxo pretendido para o piloto

1. Usuário autorizado escolhe tribunal/conexão e faz autenticação assistida.
2. LegalOS grava conexão e credenciais cifradas; a fila cria job associado a escritório, conexão e processo ou operação de carteira.
3. Worker isolado executa operação de leitura no portal.
4. Adaptador normaliza metadados do processo, eventos, documentos e cobertura.
5. LegalOS valida tenant/processo e grava eventos de forma idempotente; manifesto registra arquivo pendente/falho/capturado.
6. Binário passa pela rota de transferência, que valida hash, tamanho e tipo e o salva como documento ligado ao processo/evento.
7. Interface mostra resultado, cobertura, horário da última atualização e ação humana necessária.
8. Próximo ciclo continua incrementalmente do cursor/evento já conhecido; retrocarga prossegue em lotes controlados.

### O que cada parte deve possuir

| Componente | Responsabilidade |
|---|---|
| LegalOS | Tenant, usuários/permissões, tela do escritório, processos, eventos, documentos, estado legível da conexão e da sincronização. |
| Cofre | Certificado A1 e segredo TOTP quando exigidos; segredo cifrado e liberado ao worker somente para a conexão autorizada. |
| API/fila de jobs | Validação do pedido, identidade de tenant, idempotência, progresso, tentativas, cursores e estado após reinício. |
| Worker | Navegador/contexto isolado por conexão, recuperação de job, classificação de erros e chamada do adaptador. |
| Adaptador judicial | Login/consulta permitidos no portal específico, paginação, leitura de eventos, descoberta de links, captura de documentos e retorno no contrato comum. |
| Ingestão LegalOS | Validar contrato, processo e tenant; fazer upsert de eventos; manter manifesto e transferir arquivo com verificação. |
| Box Lab | Ambiente de teste, reprodução de consultas e suporte operacional; não deve ser a interface diária obrigatória do cliente. |

---

## 5. Identificadores, flags e estados importantes

### Estado de produto/execução

- `BOX_AVAILABLE = false`: bloqueio do Box legado. O piloto novo não deve desligar esse bloqueio global por conveniência.
- `EVOLUTION_PJE_LOGIN_ENABLED=1`: feature flag que habilita a superfície de autenticação judicial Evolution, sujeita ao ambiente/configuração.
- `COURT_SYNC_INGEST_ENABLED=1`: habilita a rota de ingestão de sincronizações no ambiente apropriado.
- `BOX_LAB_ADAPTER=tjsp-eproc`: escolhe o adaptador eproc no Box Lab; mock de PJe pode ser escolhido separadamente.
- `BOX_LAB_AUTO_SYNC_LEGALOS=1`: autoriza o envio automático de um resultado elegível ao LegalOS no modo laboratório.
- `BOX_LAB_JOB_WORKER=1`: liga o worker local do Box Lab para consumir jobs do LegalOS.
- `LEGALOS_API_URL` e `LEGALOS_API_KEY`: configuração do processo do runtime para enviar heartbeat/resultados ao LegalOS. A chave não deve ser colocada no navegador, no repositório, no relatório ou em chat.
- `ROBOT_SYNC_ENABLED=1`: chave de agendamento legado citada no serviço de portal; não confundir com a prova do job de acervo do novo piloto.

### Estados visíveis necessários

Os nomes variam entre a API local e o produto, mas a semântica precisa permanecer: aguardando fila; executando; completo; parcial; falhou; aguarda usuário/reautenticação; interrompido; adaptador indisponível; simulado. Estados simulados nunca servem como evidência de consulta real.

### Resultado parcial

Uma consulta pode conseguir ler eventos e falhar em alguns anexos, ou importar somente parte da lista de processos por paginação incompleta. O sistema precisa registrar cobertura por dimensão (eventos/documentos/acervo), exibir os itens pendentes/falhos e permitir nova tentativa sem apagar o que já foi confirmado.

---

## 6. Cinco metas que organizaram a entrega

O guia `docs/box-product-guide-five-goals.md` organizou o caminho em cinco entregas demonstráveis. Elas são marcos, não uma desculpa para deixar o produto indefinidamente em laboratório:

| Meta | Resultado demonstrável | Condição para avançar |
|---|---|---|
| **1. Provar o conector** | Box Lab consulta processo TJSP/eproc autorizado e mostra eventos, documentos e falhas individuais. | Nova consulta real reproduzível; cobertura classificada como completa/parcial e sem duplicação ao repetir. |
| **2. Ligar Box e LegalOS** | Eventos/documentos do resultado chegam ao processo certo num LegalOS de desenvolvimento. | Consulta → ingestão → linha do tempo/documentos; reenvio idempotente. |
| **3. Colocar o Box dentro do produto** | Escritório escolhe TJSP/eproc, cria conexão e acompanha jobs dentro do LegalOS, sem usar a interface separada no trabalho diário. | Um escritório piloto inicia e acompanha o job no próprio produto. |
| **4. Cofre e execução hospedada** | Worker isolado e persistente, com autenticação assistida, fila durável e recuperação. | Job sobrevive a reinício; pede ação humana quando necessário e retoma depois. |
| **5. Demonstrar e ampliar** | Piloto de 3–5 processos autorizado, com cobertura, pendências e suporte visíveis. | Fluxo repetível e demonstrável; só então expandir por tribunal/escritório. |

O plano escrito em `docs/box-integration-workplan.md` também listou oito etapas técnicas, agrupadas na prática nessas cinco metas: prova do TJSP/eproc; contrato comum; conector; persistência no LegalOS; UI oficial; piloto de 3–5 processos; réplica TJMG/TRF2 após prova; e avaliação separada de TRF3/PDPJ. Uma estimativa histórica do primeiro piloto foi de aproximadamente **3–5 semanas** com uma pessoa dedicada e sem bloqueios do portal. É estimativa datada do plano, não prazo confirmado para o estado atual.

---

## 7. Mapa de arquivos e pastas

**Convenção:** os caminhos abaixo são relativos ao repositório raiz indicado no início, salvo quando escritos como caminhos absolutos. Os arquivos de laboratório são diferentes dos serviços do produto LegalOS. O mapa descreve arquivos identificados no histórico e no workspace atual; não afirma que todos tenham sido criados na mesma data ou que estejam publicados.

### 6.1 Laboratório Box (`box-lab-ui/`)

| Caminho | Papel no trabalho |
|---|---|
| `box-lab-ui/README.md` | Como iniciar o laboratório, configurar adaptador, sessão e conexão com LegalOS; registros de operação e limitações. |
| `box-lab-ui/server.mjs` | API local, fila/sessão, health, pedidos, integração com LegalOS, heartbeat e execução/monitoramento do adaptador. A retrocarga foi localizada em uma versão em torno da linha 827 no checkpoint de 29/11; linhas podem mudar. |
| `box-lab-ui/index.html` | Interface estática do laboratório para enviar/observar pedidos e resultado. |
| `box-lab-ui/openapi.yaml` | Contrato OpenAPI dos endpoints locais e do fluxo padronizado. |
| `box-lab-ui/package.json` | Dependências e comandos locais do laboratório. |
| `box-lab-ui/job-worker.mjs` | Consumo, repetição segura e acompanhamento de jobs do LegalOS no runtime local. |
| `box-lab-ui/job-worker.test.mjs` | Testes unitários focados no worker de jobs. |
| `box-lab-ui/adapters/dispatcher.mjs` | Encaminha operações para o adaptador adequado. |
| `box-lab-ui/adapters/registry.mjs` | Registro/seleção dos adaptadores habilitados. |
| `box-lab-ui/adapters/tjsp-eproc-browser-session.mjs` | Sessão Playwright do TJSP/eproc; login no perfil persistente, descoberta de carteira, consulta de eventos e documentos. É a parte central do experimento real. |
| `box-lab-ui/adapters/tjsp-eproc.mjs` | Interface do adaptador TJSP/eproc para a API do laboratório. |
| `box-lab-ui/adapters/mock-tjsp-pje.mjs` | Adaptador simulado usado para testar contrato/fila sem afirmar consulta judicial real. |
| `box-lab-ui/adapters/trf2-pdpj-browser-session.mjs` | Protótipo separado para o TRF2/PDPJ; não deve ser tratado como eproc/TJSP. |
| `box-lab-ui/contracts/normalize-process-sync.mjs` | Normaliza o resultado do tribunal para o contrato que o LegalOS recebe. |
| `box-lab-ui/contracts/normalize-process-sync.test.mjs` | Testes do normalizador de sincronização. |
| `box-lab-ui/contracts/process-sync-result.schema.json` | JSON Schema do resultado normalizado. |
| `box-lab-ui/storage/encrypted-file-store.mjs` | Persistência local cifrada usada pelo laboratório; não substitui armazenamento de produção multi-tenant. |
| `box-lab-ui/mermaid-diagram.png` | Diagrama de arquitetura presente no diretório. |

### 6.2 UI de conexão e acesso judicial no LegalOS

| Caminho | Papel no trabalho |
|---|---|
| `src/modules/court-catalog/connect-form.tsx` | Formulário para conectar tribunal, selecionar certificado e cadastrar OTP/chave de autenticador; inclui leitura de QR local no navegador. |
| `src/modules/court-catalog/connection-panel.tsx` | Lista conexões, estados, progresso do terminal sanitizado, ações de teste e a ação recente “Importar acervo no LegalOS” para TJSP/eproc 1º grau. |
| `src/modules/court-catalog/connect-adapter-actions.ts` | Server Actions para conectar, testar, habilitar/desligar/remover acesso e enfileirar importação do acervo. |
| `src/modules/court-catalog/connection-actions.ts` | Lista destinos, certificados, conexões e eventos de progresso para a interface. |
| `src/modules/portal-access/otp-qr.ts` | Decodifica QR de autenticador no navegador e extrai URI `otpauth`; não envia a imagem como arquivo ao tribunal. |
| `src/modules/portal-access/portal-ui.tsx` | UI complementar de acessos de portal. |
| `src/modules/portal-access/actions.ts` | Server Actions do módulo de acessos de portal. |
| `src/server/services/portal-access.service.ts` | Cadastro/criptografia de credenciais e TOTP, validação de tribunal/certificado, autorização e criação de jobs. |
| `src/server/services/certificate.service.ts` | Materialização autorizada do certificado no fluxo do worker, validade e cofre. |
| `src/lib/security/pfx.ts` | Criptografia/abertura do material do certificado no cofre. |
| `src/lib/security/totp.ts` e `src/lib/pje/otp.ts` | Operações de segredo/código TOTP e parse da configuração OTP. |

### 6.3 Robô e adaptadores eproc no LegalOS

| Caminho | Papel no trabalho |
|---|---|
| `src/server/robots/pje-runner.ts` | Worker/fila do robô, abre contexto de navegador, executa login, controla jobs e progresso; recebeu suporte local para `SYNC_PORTFOLIO` em eproc. |
| `src/lib/robots/eproc/targets.ts` | Catálogo fixo de destinos eproc e origens oficiais permitidas. Ter destino cadastrado não significa homologação completa. |
| `src/lib/robots/eproc/login.ts` | Login eproc com certificado e OTP, com etapas de progresso seguras. |
| `src/lib/robots/eproc/portfolio.ts` | Descoberta somente leitura de processos na relação do eproc, verificando origem, paginação, limite e repetição de páginas. |
| `src/lib/robots/eproc/eproc-adapter.ts` | Adaptador eproc usado pelo fluxo judicial do LegalOS. |
| `src/lib/robots/eproc/panel.ts` | Leitura segura do painel eproc, sem abrir itens. |
| `src/lib/robots/eproc/report.ts` | Leitura dos relatórios do eproc em fluxos específicos, incluindo o protótipo TJMG. |
| `src/lib/robots/pje/` | Login, targets, estado do painel e classificação de resultado PJe; parte do runner compartilhado, sem declarar que o PJe esteja homologado para captura integral. |
| `src/lib/evolution-judicial-login.ts` | Flags/origens do piloto Evolution; evita reativar o Box antigo globalmente. |
| `src/lib/validation/br-documents.ts` | Validação do número CNJ usada antes de criar processo vindo do acervo. |

### 6.4 Jobs do Box e runtime no LegalOS

| Caminho | Papel no trabalho |
|---|---|
| `src/app/api/box/jobs/route.ts` | Criar/listar job de sincronização solicitado a partir de um processo no LegalOS. |
| `src/app/api/box/jobs/[jobId]/route.ts` | Consultar status/progresso do job do processo. |
| `src/server/services/box-job.service.ts` | Criação/consulta de jobs por escritório/processo e regras para TJSP/eproc. |
| `src/app/api/box-lab/jobs/claim/route.ts` | Runtime associado à chave reclama job da fila. |
| `src/app/api/box-lab/jobs/[jobId]/route.ts` | Runtime informa progresso/resultado do job. |
| `src/server/services/box-runtime.service.ts` | Heartbeat e estado do runtime do Box Lab, vínculo de instalação e estado operacional. |
| `src/app/api/box-lab/heartbeat/route.ts` | Endpoint de heartbeat autenticado do runtime. |
| `src/app/(dashboard)/integracoes/page.tsx` | Página do LegalOS para integrações e cartão/estado de runtime Box em versões recentes. |
| `src/app/admin/box/page.tsx` | Painel administrativo de metadados e atividade operacional do Box Lab/runtime. |
| `src/modules/cases/tjsp-eproc-sync-button.tsx` | Botão de sincronização individual TJSP/eproc no detalhe do processo; chama `/api/box/jobs`. |

### 6.5 Ingestão de eventos e documentos no LegalOS

| Caminho | Papel no trabalho |
|---|---|
| `src/app/api/court-sync/import/route.ts` | Rota de ingestão autenticada do contrato de sincronização. |
| `src/app/api/court-sync/[syncId]/documents/route.ts` | Recebe bytes de documento do recibo/manifesto selecionado. |
| `src/app/api/court-sync/match-processes/route.ts` | Apoio ao vínculo/matching de processos. |
| `src/server/services/court-sync-ingest.service.ts` | Valida resultado, processo/tenant, eventos, cobertura e manifesto; grava eventos idempotentes e recibo de sync. |
| `src/server/services/court-document-ingest.service.ts` | Confere hash/tamanho/tipo e armazena `Document`/`DocumentVersion` ligado ao processo e evento. |
| `src/server/services/case.service.ts` | Carteira e processos no LegalOS, permissões e visibilidade do tenant. |
| `src/server/services/plan.service.ts` | Cotas de processo/armazenamento que podem limitar a importação. |
| `src/app/(dashboard)/processos/[id]/page.tsx` | Tela de detalhe de processo em que eventos, documentos e botão individual devem se reunir. |

### 6.6 Migrations e modelo de dados relacionados

| Caminho | O que registra |
|---|---|
| `prisma/migrations/20270106000000_eproc_portal_access/migration.sql` | Extensão do cadastro de `PortalAccess` para eproc. |
| `prisma/migrations/20270119000000_case_event_document_links/migration.sql` | Vínculo de documentos aos eventos de processo e constraints de consistência. |
| `prisma/migrations/20270120000000_court_sync_receipts/migration.sql` | Recibos, cobertura e manifestos de sincronização judicial. |
| `prisma/migrations/20270123000000_box_lab_runtime_heartbeat/migration.sql` | Registro de instalação/runtime e heartbeat do Box Lab. |
| `prisma/migrations/20270124000000_box_durable_jobs/migration.sql` | Fila persistida de jobs associados a processo/runtime. |
| `prisma/migrations/20270125000000_eproc_portfolio_sync/migration.sql` | Adiciona o tipo de job de descoberta de acervo e estado `SYNCING` do acesso eproc; migration recente, não comprovadamente aplicada em produção. |
| `prisma/schema.prisma` | Modelos `PortalAccess`, `RobotJob`, `BoxJob`, `CourtSync`, `CaseEvent`, `CaseEventDocument`, `Document` e vínculos do processo. |

### 6.7 Documentos de planejamento já existentes

| Caminho | Conteúdo |
|---|---|
| `docs/box-integration-contract.md` | Contrato de resultado e fronteira de integração Box ↔ LegalOS. |
| `docs/box-integration-workplan.md` | Plano, critérios de aceite e checkpoints datados 24, 27 e 29/11/2026. Fonte importante para distinguir o que foi observado de plano futuro. |
| `docs/box-legalos-architecture-v1.md` | Arquitetura implementável do piloto TJSP/eproc dentro do LegalOS. |
| `docs/box-lab-c-architecture.md` | Visão ampliada Box Lab C como hub, incluindo isolamento de runtime, painel, multi-tenant e etapas futuras. |
| `docs/box-product-guide-five-goals.md` | Sequência de cinco metas/guias para avançar sem tentar fazer toda a infraestrutura de uma vez. |
| `docs/diagnostico-2026-11-19.md` | Diagnóstico anterior do estado de produto/integradores. |
| `docs/briefing-dev-integracoes-judiciais.html` | Briefing visual/técnico sobre integrações judiciais. |
| `docs/implementation-status.md` | Painel/documento de estado de implementação do repositório; não é específico só do Box. |
| `box-lab-ui/README.md` | Guia de execução e estado operacional do laboratório. |

---

## 8. Testes, resultados e evidências — o que cada um prova

### Testes de código

- Foram registrados testes focados para `box-lab-ui/contracts/normalize-process-sync.mjs` e `box-lab-ui/job-worker.mjs`.
- Em um checkpoint anterior, dois testes do normalizador passaram.
- Em outro checkpoint, 7 testes direcionados ao worker/normalização passaram.
- No corte mais recente de importação de acervo, `npm run typecheck` e ESLint direcionado passaram.
- Esses resultados provam propriedades do código local testado; não provam que um portal respondeu naquele momento, que a migration foi aplicada em produção, que a ingestão está publicada ou que o escritório recebeu os documentos.

### Testes com portal real

- TJSP/eproc foi acessado com sessão de navegador e VPN em certos checkpoints.
- Teste de `4013829-85.2025.8.26.0007` comprovou leitura de metadados/eventos e, em uma consulta local posterior, captura de 64 documentos no manifesto local.
- Teste de `4005098-94.2025.8.26.0009` é registrado em conversa como 59 eventos e 14 documentos transferidos, sem falha naquela transferência; a retrocarga geral continuava parcial e com HTTP 503.
- O recibo antigo de 24/11 provou que a descoberta de muitos documentos pode funcionar enquanto sua captura falha em massa por retorno HTML no lugar de PDF.

### O que não considerar prova

- `state: simulated` ou resposta mock do PJe.
- Login validado como prova de consulta completa do processo.
- Documentos identificados no DOM como prova de arquivo realmente salvo.
- Lista do catálogo como prova de que tribunal está homologado.
- Heartbeat HTTP 200 como prova de que o job, eventos e documentos chegaram ao processo certo.
- Teste local com dados/receipt como prova de ingestão no tenant correto.
- Execução parcial como histórico integral.

---

## 9. Pendências para tornar a experiência final real

### P0 — provar o fluxo do usuário em desenvolvimento

- Abrir o LegalOS local, validar a tela de conexões e confirmar se o botão TJSP/eproc aparece para o usuário autorizado.
- Aplicar a migration no banco de desenvolvimento correspondente e confirmar que `SYNC_PORTFOLIO` pode entrar na fila.
- Garantir que o worker que atende a fila está ativo, reconhecido pelo health/heartbeat e usando o mesmo tenant e conexão.
- Fazer uma importação de acervo controlada em escritório e processo de teste, observar completo/parcial e revisar os processos criados.

### P1 — eventos e documentos por processo

- Enfileirar consultas para os processos identificados/importados e executar o adaptador real dentro do runtime aprovado.
- Garantir que cursor incremental e retrocarga continuam a partir do último evento confirmado.
- Reutilizar o contrato e as rotas de ingestão para anexar eventos e transferir binários, associando documento ao evento e processo corretos.
- Exibir últimas atualizações na tela do processo e documento/estado de captura na área de documentos.
- Implementar reprocessamento de pendências sem consulta integral desnecessária nem duplicação.

### P2 — experiência de cliente e ciclo de vida da conexão

- Selecionar tribunais reais disponíveis por operação e maturidade (não apenas todo o catálogo).
- Configurar certificado A1 e OTP/QR dentro do fluxo de produto, com segredo cifrado, mensagem clara de validade/expiração, status e ação de reautenticação.
- Exibir escopo da conexão, processos abrangidos, última consulta, próximos passos, falhas, cobertura e ações da pessoa.
- Não mostrar painel técnico/stack trace ao cliente. Mensagens técnicas sanitizadas ficam em diagnóstico de suporte.

### P3 — execução hospedada e automatizada

- Migrar sessão de navegador local/assistida para worker hospedado isolado por conexão/escritório, mantendo um caminho seguro de autenticação assistida.
- Evitar depender da aplicação LegalOS aberta no computador do escritório para jobs recorrentes.
- Configurar heartbeat, monitoramento, reinício, fila durável, retry/backoff, alarmes de saúde e política de capacidade.
- Habilitar sincronização automática conservadora só depois do fluxo manual estar validado e dos limites do portal conhecidos.

### P4 — expandir com prova

- Repetir critérios de login, consulta, eventos, documentos, cobertura, retentativa e isolamento para cada tribunal/instância antes de ativar ao cliente.
- Avaliar PJe, outros eproc, e-SAJ e PDPJ individualmente. TRF3/PDPJ é experiência separada; não tratá-lo como adaptador eproc.
- Só depois do piloto: multi-escritório, múltiplos workers, operação em escala, certificados A3/agente local e outros sistemas.

---

## 10. Critério de aceite que representa a pretensão do usuário

O primeiro release merece ser apresentado como funcional quando um usuário autorizado do escritório consegue:

1. conectar **TJSP/eproc** dentro do LegalOS com certificado/OTP conforme o portal exigir;
2. ver a conexão reconhecida e recuperar a sessão sem ter que ir ao laboratório;
3. importar a lista de processos do acervo, com cobertura completa ou parcial corretamente identificada;
4. abrir um processo no LegalOS e ver as movimentações e atualizações reais do portal;
5. encontrar os documentos correspondentes, salvos e vinculados ao processo/evento correto;
6. repetir sincronização e retrocarga sem duplicar dados e sem perder o progresso;
7. entender quais arquivos ainda estão pendentes, quais falharam, por quê e se é necessária ação humana;
8. reiniciar a aplicação/worker e continuar a fila, mantendo tenant e permissões corretos;
9. visualizar última sincronização e estado do serviço, com erro útil quando indisponível;
10. fazer tudo isso sem expor segredo, sem usar peticionamento e sem depender de um fluxo de laboratório separado.

Para declarar cobertura “completa”, deve haver evidência de paginação até o fim, cobertura de eventos e documentos, tratamento dos anexos pendentes e comparação com o tribunal. “Login conectado” sozinho não é o aceite.

---

## 11. Próxima sequência prática de trabalho

1. Fazer o teste local da tela de conexão e da importação inicial de acervo no LegalOS.
2. Corrigir o que aparecer nesse teste; confirmar migration, job, worker e estado de tela.
3. Ligar a lista importada ao botão/job de consulta do processo existente, usando sempre o `caseId` selecionado.
4. Executar uma consulta real TJSP/eproc num processo autorizado e verificar, no LegalOS, eventos e arquivos persistidos no processo correto.
5. Resolver retrocarga e documentos pendentes do processo de teste, com contagem por item e sem rebaixar estado parcial para sucesso.
6. Completar fluxo de reautenticação e recuperação após falha/reinício.
7. Só então revisar hospedagem, agendamento automático e replicação de tribunal.

O foco é avançar cada vez mais perto da tela e da rotina do cliente, usando o runtime como mecanismo de execução. O trabalhador/robô existe para que o cliente veja o acervo atualizado; ele não é o produto que o cliente tem que operar.

---

## 12. Nota de precisão histórica

Este arquivo consolida contexto de conversa, checkpoints existentes no repositório e arquivos presentes no workspace em 29/11/2026. Os checkpoints têm datas diferentes e registram estados que mudaram; por isso os resultados de 24, 27 e 29/11 aparecem separados. Quando a conversa e o documento local dão resultados distintos para execuções diferentes, o texto mantém essas execuções separadas. Caminhos só são apresentados quando identificados no histórico ou no repositório; nomes de processo de teste foram mantidos apenas onde já aparecem no histórico do próprio projeto. Nenhuma informação de credencial, OTP, API key, senha, cookie ou conteúdo privado de processo é incluída.
