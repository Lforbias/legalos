# Box Lab

Laboratório independente para receber pedidos padronizados e testar conectores judiciais. O PJe segue como simulação. Os adaptadores TJSP/eproc, TJMG/eproc e TRF2/eproc usam janelas locais dedicadas do Chrome. TRF2/PDPJ e TRF3/PDPJ usam sessões isoladas do Portal Jus.br em modo experimental e somente leitura. A PDPJ-Br é a plataforma nacional de serviços; o TRF3 mantém o PJe como sistema de tramitação processual.

## Iniciar localmente

Em um terminal, dentro desta pasta, inicie a API com TRF2/eproc (ou habilite os três adaptadores eproc):

```bash
BOX_LAB_ADAPTER=trf2-eproc node server.mjs
# Para habilitar TJSP, TJMG e TRF2 na mesma execução:
BOX_LAB_ADAPTER=both node server.mjs
# Para habilitar o Portal Jus.br (TRF2/PDPJ) em uma sessão separada:
BOX_LAB_ADAPTER=trf2-pdpj node server.mjs
# Para habilitar o TRF3/PDPJ:
BOX_LAB_ADAPTER=trf3-pdpj node server.mjs
# Para manter os três eproc e ativar o TRF3/PDPJ:
BOX_LAB_ADAPTER=both,trf3-pdpj node server.mjs
```

O projeto pai já inclui `playwright-core`. Em uma cópia independente, instale a dependência listada em `package.json` antes de iniciar a API. Selecione o tribunal na interface, clique em **Abrir janela de login** e autentique-se manualmente. TJSP mantém o perfil que já existia em `~/.legalos-box-lab/eproc-profile`; TJMG e TRF2 usam perfis separados em `~/.legalos-box-lab/tjmg-eproc-profile` e `~/.legalos-box-lab/trf2-eproc-profile`. Para escolher outra raiz de perfis (por exemplo, um perfil isolado de desenvolvimento), defina `BOX_LAB_PROFILE_ROOT=/caminho/privado/box-profiles` no mesmo processo Node. A API ainda armazena dados em `~/.legalos-box-lab`; `BOX_LAB_DATA_DIR` permite escolher separadamente o diretório de dados.

## Enviar uma consulta ao LegalOS (piloto local)

Há dois caminhos. O botão manual **Enviar resultado ao LegalOS** continua disponível para diagnóstico de recibos já capturados. No caminho de produto, a pessoa seleciona **Sincronizar TJSP/eproc** dentro do processo no LegalOS; o runtime busca jobs persistidos e devolve progresso à tela. Para habilitar esse worker local, configure `BOX_LAB_JOB_WORKER=1` e `BOX_LAB_AUTO_SYNC_LEGALOS=1` no mesmo processo Node, além da URL e da chave abaixo. A chave associa a instância a um escritório; não compartilhe o runtime entre escritórios.

Este modo continua sendo **piloto local de um escritório por instância**: a `LEGALOS_API_KEY` tem escopo de um único escritório. Não exponha esta API local à internet nem compartilhe a instância entre escritórios. O painel administrativo do LegalOS já mostra escritórios, certificados, sincronizações e heartbeat; provisionamento de chaves, vínculo multi-escritório e workers hospedados continuam nas próximas etapas.

1. No LegalOS local, configure `COURT_SYNC_INGEST_ENABLED=1` no `.env` e reinicie `npm run dev`. A configuração padrão mantém a importação desligada.
2. Em **Integrações → API do LegalOS**, crie uma chave com os escopos `court:sync` e `court:documents:write`. A tela mostra a chave uma única vez; mantenha-a apenas no ambiente local.
3. Pare a API Box Lab antiga com `Ctrl+C`. No mesmo terminal, configure o endereço e a chave e inicie explicitamente o worker da fila:

   ```zsh
   export LEGALOS_API_URL="http://localhost:3000"
   read -s "LEGALOS_API_KEY?Cole a chave gerada no LegalOS: "
   export LEGALOS_API_KEY
   export BOX_LAB_AUTO_SYNC_LEGALOS=1
   BOX_LAB_JOB_WORKER=1 BOX_LAB_ADAPTER=tjsp-eproc node server.mjs
   ```

   Para usar uma instalação LegalOS remota, o endereço deve usar HTTPS. A chave fica no processo local do Box Lab e não é enviada à interface do navegador. Depois da inicialização, `GET http://127.0.0.1:4174/health` mostra `legalOSJobWorker.enabled`, `ready` e `blockers`, sem revelar a chave.
4. Para o fluxo de produto, autentique a sessão TJSP/eproc no runtime e aguarde o heartbeat indicar sessão autenticada. No LegalOS, abra um processo TJSP/eproc existente e clique em **Sincronizar TJSP/eproc**. O job fica associado ao escritório, ao runtime e ao processo selecionado; o runtime não recebe certificado, senha ou semente TOTP pelo payload.

O botão manual segue útil para suporte, mas não substitui a ação dentro do processo. O piloto só habilita a criação do job quando há runtime recente no mesmo escritório, adaptador `tjsp-eproc`, sessão autenticada e envio automático ativo.

O LegalOS grava eventos de modo idempotente. Cada anexo é validado por tamanho, formato e SHA-256; o limite inicial é 8 MB por arquivo. No fluxo iniciado dentro do processo, o worker repete consultas para buscar anexos pendentes e recuperar transferências temporariamente falhas no mesmo job: até 12 lotes, no máximo 30 minutos, encerrando após três lotes sem progresso. Se ainda houver anexos ou o histórico estiver incompleto, o resultado permanece **parcial**. O botão informa quantos eventos e documentos foram importados e eventuais falhas.

### Monitoramento automático TJSP/eproc (MVP local)

Depois de enviar a sincronização inicial ao LegalOS, abra os detalhes desse resultado TJSP/eproc e ative **Sincronização automática**. Escolha um intervalo de 15 minutos a 24 horas; **Sincronizar agora** inicia um ciclo sem aguardar. O monitor usa a sessão local autenticada, consulta somente leitura e encaminha eventos e anexos novos. Ele armazena o estado no arquivo criptografado local e mantém um registro dos documentos enviados para evitar retransmitir os anexos antigos. Se a sessão expirar ou a API reiniciar durante uma consulta, o ciclo falha com uma mensagem e tenta novamente no próximo horário; faça login manualmente no eproc. O controle **Pausar** interrompe novas consultas.

O navegador local e a API do Box Lab precisam permanecer abertos para os horários agendados acontecerem. Este MVP automático está habilitado apenas para TJSP/eproc; os demais conectores continuam disponíveis para consultas manuais.

### Sincronização da carteira

Com TJSP/eproc selecionado e a sessão autenticada, use **Descobrir processos** no painel de sessão. O Box lê a opção oficial “Relação de Processos” e envia os CNJs ao endpoint de correspondência do LegalOS. Quando a lista estiver completa, processos ausentes são cadastrados como processos judiciais TJSP/eproc, vinculados ao escritório e ao usuário que autorizou a chave; o registro entra na carteira e na linha do tempo com auditoria de criação. Cadastros sigilosos sem acesso não são duplicados, e números ambíguos não são criados. Se a leitura da lista ficar incompleta, não há cadastro automático. Revise as contagens e inicie a fila. A fila processa um caso por vez e continua a retrocarga dos anexos em lotes; a duração depende da quantidade de processos e documentos. Ao concluir cada processo, ele entra no monitor recorrente selecionado (diariamente por padrão).

O Box Lab não recebe nem armazena senha ou certificado. O usuário faz o login diretamente na janela oficial do tribunal. A API envia o número CNJ para essa sessão somente após confirmação na interface. Consultas e abertura de documentos anexados a eventos ficam em leitura; o adaptador não peticiona nem movimenta processos. Verificações antirobô, quando aparecerem, exigem ação humana e nunca são contornadas.

O conector TRF2/PDPJ usa o Portal Jus.br, mantém perfil de navegador próprio em `~/.legalos-box-lab/trf2-pdpj-jusbr-profile` e ainda é experimental. Nesta fase, mostra os movimentos e itens de documento que o portal expõe na tela; não garante histórico integral nem baixa os arquivos dos autos. Compare os resultados com o portal oficial antes de utilizá-los.

O conector TRF3/PDPJ também usa o Portal Jus.br, com perfil isolado em `~/.legalos-box-lab/trf3-pdpj-jusbr-profile`. Ele aceita somente CNJ do TRF3 (segmento `4.03`) e permanece experimental: apresenta movimentos e itens de documento que a tela expuser, sem garantir o histórico integral nem baixar os autos.

Para continuar testando apenas o fluxo fictício do PJe, use `BOX_LAB_ADAPTER=mock node server.mjs`. O mock não usa o número do processo nem acessa a internet; o resultado final será `simulated`.

Em outro terminal, dentro desta pasta, inicie o servidor da interface:

```bash
python3 -m http.server 4173
```

Abra `http://localhost:4173`.

## Teste manual do TRF2/eproc

1. Pare a API atual com `Ctrl+C` e inicie-a com `BOX_LAB_ADAPTER=trf2-eproc node server.mjs` (ou `both` para manter TJSP e TJMG habilitados).
2. Mantenha a interface aberta em `http://localhost:4173` e atualize a página.
3. Selecione **TRF2 · eproc**, clique em **Abrir janela de login** e autentique-se manualmente no portal oficial do TRF2.
4. Volte ao Box Lab, clique em **Verificar login** e confirme que aparece **Login confirmado nesta sessão local**.
5. Envie um número CNJ de processo que pertença ao TRF2 e esteja no eproc. Confirme a mensagem que identifica o número e o destino TRF2/eproc.
6. Abra os detalhes do pedido. O resultado mostra o histórico completo de eventos encontrado na página do eproc e o estado de cada documento associado. Compare os campos com a tela oficial.
7. A sincronização registra todos os eventos e todos os anexos encontrados numa única consulta. A captura tenta até 5 anexos por consulta (`BOX_LAB_DOCUMENTS_PER_SYNC`, configurável até 20); cada transferência tem até 180 segundos (`BOX_LAB_DOCUMENT_TIMEOUT_MS`) e, no clique dentro do processo, a tela é aguardada por 30 segundos. Uma consulta não começa outro anexo depois de 5 minutos ou 200 MiB capturados; o restante fica para a próxima. Lotes rotativos evitam que uma consulta fique presa em dezenas de anexos e priorizam arquivos ainda não tentados. Não há limite de negócio para o tamanho do anexo, apenas um teto técnico de memória de 512 MiB por arquivo (`BOX_LAB_MAX_DOCUMENT_BYTES`). JSON e documentos ficam criptografados localmente. O painel mostra o progresso, link para cada documento salvo e a falha específica dos anexos que o eproc não entregou. Imagens, áudios e vídeos são reconhecidos pelo conteúdo do arquivo.
8. Se algum documento ficar pendente ou falhar, envie outra consulta do mesmo processo para tentar o próximo lote. Eventos e documentos já salvos não são baixados novamente; anexos pendentes continuam identificados até serem capturados ou marcados como indisponíveis.

```bash
BOX_LAB_ADAPTER=trf2-eproc node server.mjs
```

## Teste manual do TRF2/PDPJ (experimental)

1. Pare a API com `Ctrl+C` e inicie com `BOX_LAB_ADAPTER=trf2-pdpj node server.mjs`.
2. Atualize `http://localhost:4173` e selecione **TRF2 · PDPJ (Portal Jus.br)**.
3. Clique em **Abrir janela de login** e autentique-se manualmente no Jus.br. Gov.br pode exigir autenticação adicional.
4. Volte ao Box Lab, confira a sessão e envie um número CNJ do TRF2.
5. Compare os movimentos e os itens listados com o processo no portal oficial. Esta versão não baixa os PDFs nem confirma que o Jus.br retornou o histórico completo.

## Teste manual do TRF3/PDPJ (experimental)

1. Pare a API com `Ctrl+C` e inicie com `BOX_LAB_ADAPTER=trf3-pdpj node server.mjs` (ou `BOX_LAB_ADAPTER=both,trf3-pdpj` para manter os eproc habilitados).
2. Atualize `http://localhost:4173` e selecione **TRF3 · PDPJ (Portal Jus.br)**.
3. Clique em **Abrir janela de login** e autentique-se manualmente no Jus.br.
4. Volte ao Box Lab e envie um processo do TRF3, com segmento CNJ `4.03`.
5. Compare movimentos e itens listados com o Portal Jus.br. Esta versão não baixa os PDFs nem confirma que o histórico retornado esteja completo.

Se a janela não abrir, confira se o Chrome está instalado. Se estiver em outro caminho, inicie com `BOX_LAB_CHROME_PATH=/caminho/do/Chrome BOX_LAB_ADAPTER=trf2-eproc node server.mjs`.

Se o eproc pedir verificação humana ou o parser não confirmar o processo, o pedido não será marcado como concluído; revise a janela e os detalhes antes de tentar de novo.

## API v1

- `GET /health` — estado da API local; `legalOSJobWorker.ready` e `blockers` indicam se o worker está habilitado e quais pré-requisitos faltam, sem revelar credenciais.
- `GET /api/v1/tjsp-eproc/session` — estado da sessão dedicada do eproc.
- `GET /api/v1/tjmg-eproc/session` — estado da sessão dedicada do TJMG/eproc.
- `POST /api/v1/tjmg-eproc/session/open` — abre a janela de login manual do TJMG.
- `POST /api/v1/tjmg-eproc/session/close` — fecha a janela local do TJMG.
- `GET /api/v1/trf2-eproc/session` — estado da sessão dedicada do TRF2/eproc.
- `POST /api/v1/trf2-eproc/session/open` — abre a janela de login manual do TRF2.
- `POST /api/v1/trf2-eproc/session/close` — fecha a janela local do TRF2.
- `GET /api/v1/trf2-pdpj/session` — estado da sessão local do Portal Jus.br.
- `POST /api/v1/trf2-pdpj/session/open` — abre a janela do Portal Jus.br para login manual.
- `POST /api/v1/trf2-pdpj/session/close` — fecha a janela local do Portal Jus.br.
- `GET /api/v1/trf3-pdpj/session` — estado da sessão local do Portal Jus.br para TRF3.
- `POST /api/v1/trf3-pdpj/session/open` — abre a janela do Portal Jus.br para login manual no conector TRF3/PDPJ.
- `POST /api/v1/trf3-pdpj/session/close` — fecha a janela local do conector TRF3/PDPJ.
- `POST /api/v1/tjsp-eproc/session/open` — abre a janela de login manual.
- `POST /api/v1/tjsp-eproc/session/close` — fecha a janela local.
- `POST /api/v1/box/requests` — valida e recebe um pedido padronizado.
- `GET /api/v1/box/requests/{requestId}` — recupera o estado atual do pedido persistido.
- `POST /api/v1/box/requests/{requestId}/retry` — retenta manualmente um pedido falho, interrompido ou aguardando adaptador. Ações de carteira usam o próprio job.
- `GET /api/v1/box/requests` — lista os pedidos mais recentes.
- `GET /api/v1/box/documents/{sha256}` — baixa um documento salvo localmente, após descriptografá-lo em memória.
- `GET /api/v1/box/events` — lista eventos recentes sem incluir o número do processo.
- `GET /api/v1/box/queue` — mostra os pedidos enfileirados e seus estados.
- `POST` retorna `202 queued` e um `requestId`.

### Fila e execução de jobs

Pedidos, tentativas, próximo horário de retentativa e histórico recente de progresso são gravados no snapshot local criptografado por escrita atômica. Na inicialização, pedidos ainda na fila são recuperados; uma consulta somente de leitura que estava em execução é recolocada na fila, até o limite de três tentativas automáticas. Falhas transitórias de conexão usam espera progressiva de 5 e 20 segundos. Sessão expirada, verificação humana e outros estados não transitórios aguardam intervenção. Após falha final, pedidos individuais podem ser reenfileirados pelo painel ou endpoint de retentativa.

Este é um job runner durável de **uma instância local**. A fila de execução pronta permanece na memória e é reconstruída a partir do estado persistido; não há concorrência entre processos, leasing distribuído, workers por escritório/conexão nem fila hospedada. Esses itens continuam pertencendo à etapa de hospedagem do Box Lab C.

O ciclo pode terminar em `waiting_adapter`, `simulated`, `succeeded`, `awaiting_human` ou `failed`. Se a API reiniciar durante `running`, a consulta somente de leitura é recuperada da fila e pode ser repetida automaticamente até o limite de três tentativas. Contrato detalhado: [`openapi.yaml`](./openapi.yaml). TJSP/PJe/SIMULACAO é fictício. TJSP/eproc, TJMG/eproc e TRF2/eproc consultam dados reais via navegador local. TRF2/PDPJ e TRF3/PDPJ consultam o Portal Jus.br em modo experimental. Nenhum desses adaptadores peticiona ou altera o processo.

Pedidos, resultados, histórico incremental (eventos e metadados de anexos) e documentos ficam criptografados com AES-256-GCM em `~/.legalos-box-lab/`; chave e diretórios têm permissões restritas ao usuário. Uma atualização migra para criptografia qualquer índice incremental local criado por uma versão anterior. Eventos operacionais não contêm o número do processo. As sessões de navegador são mantidas em perfis separados por tribunal; cada perfil contém cookies e não deve ser copiado ou compartilhado. A API escuta somente em `127.0.0.1`; não a exponha à internet. Nunca envie certificados, senhas, tokens ou chaves privadas no corpo da requisição.

## Referências para o próximo adaptador

- [Padrões de API do PJe](https://docs.pje.jus.br/manuais-basicos/padroes-de-api-do-pje/) — convenções técnicas do ecossistema; não comprova que uma instalação específica esteja aberta para este cliente.
- [Cronograma oficial do TJSP + eproc](https://www.tjsp.jus.br/eproc/CronogramaImplantacao) — acompanhamento da implantação por competência e unidade.
- [Consulta unificada do TJSP](https://www.tjsp.jus.br/eproc/Duvidas/Duvida?id=12&pagina=1) — orientação oficial para direcionar a consulta entre eproc e SAJ.
- [Acesso oficial TJMG/eproc](https://eproc1g.tjmg.jus.br/eproc/) — sistema eproc de primeiro grau do TJMG.
- [Sistemas processuais do TRF2](https://www.trf2.jus.br/trf2/artigo/coport/sistemas-processuais) — página oficial e acesso ao eproc do TRF2.

## Teste manual da persistência

Para validar a persistência sem tocar no armazenamento normal do usuário, inicie a API numa porta e pasta isoladas, por exemplo `BOX_LAB_DATA_DIR=/tmp/box-lab-check BOX_LAB_PORT=4274 BOX_LAB_ADAPTER=mock node server.mjs`. Envie um pedido simulado, pare a API com `Ctrl+C`, reinicie-a com os mesmos valores e confirme que o pedido e o resultado continuam disponíveis. Atualizar a página não deve criar outro pedido. Para conferir retomada manual, crie o pedido sem adaptador (`BOX_LAB_ADAPTER=`), reinicie com `BOX_LAB_ADAPTER=mock` e chame `POST /api/v1/box/requests/{requestId}/retry`.
# Box Lab API: heartbeat do runtime

Quando `LEGALOS_API_URL` e `LEGALOS_API_KEY` estão configurados, a instância envia um heartbeat autenticado ao LegalOS a cada 60 segundos. O identificador da instalação é criado uma vez em `~/.legalos-box-lab/installation-id` e permanece estável entre reinicializações.

O heartbeat informa somente o nome da instância, IDs dos adaptadores ativos, estado geral da sessão, opção de envio automático e horário da última sincronização. Não transmite certificado, chave privada, cookie, senha, número de processo ou conteúdo de autos. A chave precisa ter o escopo `court:sync`; o LegalOS associa o runtime ao escritório da própria chave.

Falhas repetidas de comunicação não geram uma linha de aviso a cada ciclo: o worker aumenta o intervalo entre tentativas até 60 segundos e só volta a registrar o mesmo erro quando ele muda. Quando a conexão retorna, registra uma única mensagem de recuperação.

O painel `/admin/box` mostra `Online` enquanto recebe heartbeat recente (até 150 segundos) e `Offline` depois disso. Estado de sessão aparece separado: autenticado, login necessário, adaptador desativado ou desconhecido.
