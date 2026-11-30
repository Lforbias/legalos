# Plano de integração do Box ao LegalOS

**Objetivo:** entregar consultas judiciais somente de leitura dentro do LegalOS, começando pelo TJSP/eproc, com eventos e documentos armazenados e sincronizados de forma incremental.

**Escopo inicial:** consulta de processo, histórico de eventos e anexos. Não inclui peticionamento.

## Estado confirmado em 24/11/2026

- `box-lab-ui` é um laboratório local separado do produto.
- A API do laboratório respondeu `status: ok` e tinha TJSP/eproc, TJMG/eproc, TRF2/eproc e TRF3/PDPJ habilitados.
- A sessão TJSP/eproc foi reconhecida como autenticada após o login manual.
- O teste existente de 24/11/2026 às 14:32 (`boxreq_2a4f9613-1441-4963-8c74-0e19abf043c0`) consultou 74 eventos e identificou 63 documentos: 9 foram salvos e 54 falharam. Uma consulta duplicada posterior não trouxe eventos novos nem salvou arquivos; ela não deve ser usada como nova prova nem repetida.
- Uma consulta duplicada foi iniciada por engano depois do teste existente. Ela terminou sem evento novo e salvou zero arquivos; não deve ser usada como nova prova nem repetida. A sessão foi reaberta, mas no último estado retornou `page_not_recognized`.
- TRF3/PDPJ é uma experiência distinta pelo Portal Jus.br; não é eproc. O estado observado no momento foi `login_required`.
- No LegalOS principal, `BOX_AVAILABLE` está `false` e as rotas antigas do Box retornam 404/410. Existe um piloto de login eproc na Evolution, mas o próprio catálogo limita seu resultado à confirmação de login/painel; consulta de autos e documentos ainda não está implementada.
- O catálogo principal já possui destinos eproc para mais de um tribunal. Ter um destino no catálogo ou conseguir login não significa que a consulta esteja operacional.
- Foi criado um rascunho v1 do contrato comum em `docs/box-integration-contract.md` e `box-lab-ui/contracts/process-sync-result.schema.json`. O conversor `box-lab-ui/contracts/normalize-process-sync.mjs` foi aplicado ao recibo local já existente das 14h32: preservou 74 eventos e 63 documentos, classificando 9 como capturados e 54 como falha. Dois testes unitários focados passaram. Nenhuma consulta nova foi enviada. A validação completa contra JSON Schema continua pendente.
- O schema do LegalOS agora descreve a chave única dos eventos externos, a relação `CaseEventDocument` com conferência de mesmo escritório/processo e a origem `COURT` das versões. A migração aditiva em `prisma/migrations/20270119000000_case_event_document_links/migration.sql` tem uma barreira que interrompe a execução se encontrar chaves de evento duplicadas. Em 24/11, foi iniciado um Postgres Docker novo, isolado em `127.0.0.1:5432`; o nome já existente no segundo `docker run` era esperado porque o primeiro comando criou o container. As 98 migrações foram aplicadas nesse banco vazio, incluindo `20270119000000_case_event_document_links` e `20270120000000_court_sync_receipts`. A tabela `case_events` ficou com 0 linhas e 0 chaves duplicadas nesse banco recém-criado; isso não verifica dados de outro banco nem de produção. `prisma validate` passou.
- Foi adicionada `CourtSync` para guardar recibos de sincronização, cobertura e manifesto de documentos com falhas retentáveis. `ingestCourtSync` valida contrato v1, confere o número CNJ com um processo existente e visível, faz upsert idempotente dos eventos e salva o estado dos anexos sem registrar os binários como documentos antes da transferência. A rota autenticada `/api/court-sync/import` está desligada por padrão e requer `COURT_SYNC_INGEST_ENABLED=1`; ela não consulta tribunal nem reativa o Box antigo. A migração `20270120000000_court_sync_receipts` foi aplicada ao Postgres Docker local em 24/11. URLs em mensagens de erro do manifesto são removidas antes de persistir.
- A transferência individual de anexos também está implementada em `/api/court-sync/{courtSyncId}/documents`: só aceita documento marcado como capturado no manifesto, verifica tamanho, assinatura/tipo e SHA-256, grava `Document`/`DocumentVersion` e associa ao evento. PDF e HTML/HTM são aceitos; o HTML fica como anexo para download, não é renderizado inline. As duas rotas aceitam Bearer API key por escopos novos e revogáveis, além de sessão same-origin para uso manual.
- O Box Lab agora tem botão de envio ao LegalOS: o servidor local normaliza o recibo salvo, envia os eventos e transfere os binários marcados como capturados. A chave fica no ambiente do processo Node, não no navegador. É necessário configurar `LEGALOS_API_URL`, `LEGALOS_API_KEY`, habilitar a flag somente no LegalOS de desenvolvimento e ter o processo existente no escritório de destino.

## Checkpoint operacional em 27/11/2026

- A interface local respondeu HTTP 200 em `127.0.0.1:4173`; a API respondeu `status: ok` em `127.0.0.1:4174`. A fila local reportou 365 registros: 353 concluídos, 6 falhos, 1 interrompido, 2 aguardando adaptador e 2 simulados; não havia itens enfileirados nem retentativas aguardando.
- A instância ativa não tem `LEGALOS_API_URL`/`LEGALOS_API_KEY` configurados (`legalOSHeartbeat.configured: false`), portanto ainda não envia heartbeat nem resultados automaticamente ao LegalOS.
- A sessão TJSP/eproc está em `page_not_recognized`. A tentativa de abrir a sessão retornou `login_required` porque o portal não respondeu antes do timeout; o Chrome exibiu `ERR_CONNECTION_TIMED_OUT` para `eproc1g.tjsp.jus.br`.
- Foi analisado somente o recibo existente `boxreq_2a4f9613-1441-4963-8c74-0e19abf043c0`; nenhuma nova consulta foi enviada. Ele contém 74 eventos e 63 documentos: 9 salvos e 54 falhos. Os 54 casos têm o mesmo padrão: o eproc respondeu HTTP 200 com `application/pdf`, mas o corpo tinha apenas 601 bytes começando por `<!doctype html>`; a rota autenticada de download também não entregou um PDF.
- Conclusão operacional: o próximo teste de anexos depende de recuperar a sessão/rede do eproc. Não repetir a consulta completa nesta máquina enquanto houver timeout; quando o portal estiver acessível, retomar os anexos pendentes em lotes e conferir a cobertura antes de considerar a Meta 1 concluída.

## Checkpoint operacional em 29/11/2026

- A sessão local do TJSP/eproc voltou a `authenticated`. Uma consulta somente de leitura do processo de teste `4013829-85.2025.8.26.0007` foi concluída pelo adaptador `tjsp-eproc-browser-v1`: 76 eventos e 64 documentos no resultado.
- O manifesto local indica os 64 documentos como `saved`, sem itens pendentes ou falhos. Nesta consulta incremental não havia evento nem documento novo a importar. Isso confirma a recuperação da sessão e da captura local; não substitui a validação dos dados importados no LegalOS.
- O LegalOS local voltou a responder HTTP 200 em `http://localhost:3000` usando Next.js com Webpack e polling de arquivos. O Box Lab continua respondendo em `127.0.0.1:4174`.
- A ingestão está habilitada nos arquivos locais `.env` e `.env.local`, mas a instância ativa do Box Lab ainda informa `legalOSHeartbeat.configured: false`: o processo Node que está rodando não recebeu `LEGALOS_API_URL` nem `LEGALOS_API_KEY`.
- Foi criada na tela Integrações a chave dedicada `Box Lab local · TSA_TECH`, com validade de um ano e somente os escopos `court:sync` e `court:documents:write`. O segredo apareceu uma única vez; não foi incluído no chat nem no repositório.
- Depois da reinicialização com `LEGALOS_API_URL=http://localhost:3000` e `BOX_LAB_AUTO_SYNC_LEGALOS=1`, o `/health` confirmou heartbeat HTTP 200. O painel `/admin/box` mostra a instância `Box Lab · Luizs-MacBook-Air.local` como `Online`, vinculada ao escritório de demonstração; o estado de sessão reportado pelo runtime é `fechada`.
- O envio manual do recibo concluído `boxreq_8a905622-1c7e-4b3c-933c-26e611b04ee6` foi recusado pelo LegalOS porque o número CNJ não está cadastrado como processo visível no escritório associado à chave. Nenhum evento nem documento foi importado. A consulta do eproc não foi repetida.
- O envio manual falhou porque tentou descobrir o processo pelo número CNJ no escritório associado à chave, sem receber o `caseId` selecionado pelo usuário. Isso confirma a limitação do fluxo de laboratório; não é o caminho do produto e não deve ser contornado criando processo fictício ou pedindo cadastro manual como requisito da consulta.
- A arquitetura de produto aprovada é: processo existente selecionado no LegalOS → job persistido e associado ao escritório/processo/conexão → worker isolado por conexão executa TJSP/eproc → eventos e documentos entram no mesmo processo por ingestão idempotente. `BOX_AVAILABLE=false` permanece como bloqueio global do Box antigo; o piloto precisa ser habilitado por escritório.
- Em 29/11, foi criado o primeiro corte de produto: `box_jobs` é uma fila persistida por escritório, processo e runtime; `/api/box/jobs` cria/lista o estado usando a sessão LegalOS; `/api/box-lab/jobs/claim` e `/api/box-lab/jobs/{id}` permitem ao runtime associado à chave buscar jobs e reportar progresso; o detalhe do processo ganhou a ação `Sincronizar TJSP/eproc`. O worker local encaminha o `caseId` selecionado para a ingestão. A migração `20270124000000_box_durable_jobs` e a geração do Prisma Client foram concluídas no desenvolvimento local.
- O worker Box Lab consome jobs quando iniciado com `BOX_LAB_JOB_WORKER=1`, além de `BOX_LAB_AUTO_SYNC_LEGALOS=1`, URL e chave de API. O runtime tem que reportar adaptador `tjsp-eproc`, sessão autenticada e heartbeat recente. A sessão de navegador ainda é local e assistida; o cofre LegalOS não está conectado à liberação de credenciais para esse runtime.
- Próximo aceite técnico: reiniciar o runtime com o worker habilitado e percorrer `botão do processo → job persistido → consulta existente do TJSP/eproc → importação no mesmo processo → eventos/documentos na tela`. Em seguida, ligar o cofre/autorização de conexão ao runtime e hospedar workers isolados por escritório. A chave e o botão manual continuam ferramentas de laboratório/suporte, não o fluxo normal do cliente.
- Na validação seguinte, `GET /api/v1/tjsp-eproc/session` reportou `closed`; `/health` reportou heartbeat LegalOS HTTP 200 e `sessionState: closed`. O processo do Box Lab não expõe se `BOX_LAB_JOB_WORKER=1` está ativo. Foi adicionado ao `/health` o bloco `legalOSJobWorker` com `enabled`, `ready` e `blockers` (sem segredos) para verificar a próxima inicialização. O teste ponta a ponta continua aguardando sessão TJSP/eproc autenticada.

## Etapas e critérios de aceite

| Etapa | Estimativa | Entrega | Aceite |
|---|---:|---|---|
| 1. Provar TJSP/eproc no laboratório | 1 dia, após login disponível | Consulta real do processo conhecido; comparação com o portal; validação do histórico e dos anexos | Resultado, eventos e documentos conferidos. Pendências são identificadas e podem ser retentadas sem duplicação. |
| 2. Fixar contrato comum | 1–2 dias | Formato normalizado de consulta, evento, documento, cursor, status e erro | O resultado do TJSP/eproc pode ser salvo sem depender de nomes ou seletores específicos da tela. |
| 3. Definir e construir o conector local | 3–5 dias | Processo local que mantém a sessão autorizada e envia os resultados ao LegalOS por canal autenticado | Senha, certificado e cookies não são enviados em payloads de consulta; conexão só é aceita por usuário/dispositivo vinculado. |
| 4. Persistir no LegalOS | 3–5 dias | Sincronização idempotente em `CaseEvent` e `Document`, com armazenamento já usado pelo LegalOS | Nova sincronização não duplica eventos/arquivos; reinício não perde estado; documentos pendentes ficam visíveis. |
| 5. Reconstruir UI oficial do Box | 2–4 dias | Tela de processos e detalhe da sincronização atrás de feature flag | Um usuário autorizado inicia consulta, acompanha status e acessa eventos/arquivos vinculados ao processo. |
| 6. Piloto TJSP/eproc | 3–5 dias | Validar 3–5 processos autorizados e fluxos de erro/retentativa | Concordância com o portal em amostra revisada; nenhuma sincronização parcial é rotulada como completa. |
| 7. Replicar TJMG/eproc e TRF2/eproc | 3–7 dias por tribunal | Configuração e homologação por destino, sem alterar o formato comum | Cada tribunal passa individualmente pelos critérios da etapa 1 e 6. |
| 8. Avaliar TRF3/PDPJ | Separada, após provar acesso | Teste de consulta via Jus.br, sem tratar como eproc | Consulta real confirmada; cobertura de eventos e documentos medida e exibida com limites explícitos. |

**Estimativa:** aproximadamente 3–5 semanas para o primeiro piloto integrado, com um desenvolvedor em dedicação contínua e sem bloqueios do portal. Os demais tribunais e a disponibilidade do login podem alterar o prazo. A estimativa anterior de 5–7 semanas é o cenário mais conservador para um primeiro fluxo pronto para piloto.

## Próximas etapas

1. Implementar a disponibilidade por escritório piloto sem alterar `BOX_AVAILABLE` para todos.
2. Expor a ação de sincronização no processo existente; o `POST` cria um job idempotente e o `GET` mostra seu estado e progresso.
3. Ligar o runtime do Box Lab como worker do job, mantendo o adaptador TJSP/eproc e sem expor credenciais no payload.
4. Enviar eventos e documentos ao `caseId` que originou o job e confirmar reexecução sem duplicatas.
5. Retomar a investigação dos documentos históricos pendentes em uma execução separada; não misturar essa tarefa com a primeira integração do fluxo de produto.

## Bloqueio atual

Na reabertura mais recente, `POST /api/v1/tjsp-eproc/session/open` retornou `page_not_recognized` (`eprocPageCount: 0`). O resultado existente das 14:32 permanece a evidência da consulta; o próximo trabalho deve analisar os 54 anexos pendentes antes de qualquer nova pesquisa completa. Não usar a sessão do Jus.br como evidência de login no eproc.

## Verificações de segurança

- Exigir permissão por escritório, usuário e processo.
- Guardar credenciais e certificados cifrados, com acesso mínimo e trilha de auditoria.
- Não executar peticionamento nem alterações no tribunal neste piloto.
- Diferenciar `completo`, `parcial`, `pendente` e `falhou`; nunca inferir completude apenas pelo sucesso do login.
- Manter TRF3/PDPJ separado dos conectores eproc até validar o fluxo real no Jus.br.
