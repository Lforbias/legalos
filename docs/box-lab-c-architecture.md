# Box Lab C — arquitetura-alvo

> **Arquitetura de produto priorizada:** [Box dentro do LegalOS — arquitetura implementável v1](./box-legalos-architecture-v1.md). Este documento registra a visão mais ampla do Box Lab C; a v1 implementável limita o primeiro piloto a TJSP/eproc, leitura, um escritório e integração ponta a ponta antes da expansão multi-escritório.

**Objetivo:** transformar o Box Lab, hoje um laboratório local, no **Box Lab C**, um hub central de conectores e operação do LegalOS. O Box Lab C autentica os escritórios/conexões, coordena os conectores, trata os dados e os entrega automaticamente ao LegalOS. Também mantém o painel operacional multi-escritório que já existe como base visual. O LegalOS oferece a experiência diária de cada escritório e continua como fonte oficial de processos, clientes, permissões e documentos.

## Estado atual confirmado no repositório

- O Box Lab é uma API Node local e uma interface estática, com adaptadores separados por tribunal/sistema.
- TJSP/eproc, TJMG/eproc e TRF2/eproc usam perfis locais persistentes do navegador. A pessoa autentica manualmente no portal oficial; o Box Lab não guarda senha ou certificado.
- Há fila de consultas, armazenamento local criptografado, contrato normalizado, envio de eventos/anexos para as rotas de ingestão do LegalOS e monitoramento automático de TJSP/eproc.
- A fila local agora persiste pedidos e progresso em snapshot criptografado com gravação atômica; recupera pendências no reinício, repete consultas somente de leitura após falhas transitórias (até três tentativas) e permite reenfileirar pedidos individuais após falha final.
- A durabilidade ainda é de instância única: a fila pronta vive na memória e é reconstruída do snapshot. Não há banco transacional de jobs, lease distribuído, workers concorrentes ou retentativa por escritório/conexão.
- Iniciado o C1 local: com `BOX_LAB_AUTO_SYNC_LEGALOS=1`, uma consulta individual concluída e somente de leitura é entregue automaticamente à organização vinculada à API key. O estado da entrega fica no pedido; a ação de reenvio só aparece para falha/parcialidade. A sincronização de carteira já tinha envio automático.
- Iniciada a visão operacional central em `/admin/box`: superadministradores com 2FA podem consultar metadados de certificados e as cinco sincronizações mais recentes por escritório, incluindo operador, estado e cobertura. A tela não mostra material do certificado nem conteúdo do processo. Esta primeira tela usa a autenticação e o banco do LegalOS; a autenticação federada/embutida no portal Box Lab C permanece etapa posterior.
- A transferência para o LegalOS ainda depende de `LEGALOS_API_URL` e `LEGALOS_API_KEY` no ambiente do processo local. O monitor exige que esse processo permaneça em execução.
- Não existe ainda painel multi-escritório, identidade de conexão por escritório/usuário, cofre de certificados, provisionamento de conectores hospedados nem operação de produção com alta disponibilidade.
- A transferência automática recém-adicionada é somente um piloto de um escritório por instância. O Box Lab atual não tem autenticação administrativa para exposição segura ao VPS.

## Alvo: Box Lab C como hub + produto dentro do LegalOS

```mermaid
flowchart TB
    subgraph LegalOS["LegalOS — produto do escritório"]
        OfficeUI["Área Jurídico / Box: processos, eventos e documentos"]
        OfficeIAM["Escritório, equipe e permissões"]
        OfficeAPI["API LegalOS: solicitações e ingestão automática"]
        OfficeDB["Processos, eventos, documentos e histórico"]
        OfficeUI --> OfficeIAM
        OfficeUI --> OfficeAPI
        OfficeAPI --> OfficeDB
    end
    subgraph BoxLabC["Box Lab C — hub central e painel operacional"]
        AdminUI["Painel: escritórios, certificados, pessoas e andamento"]
        Auth["Autenticação, vínculo LegalOS e identidade do escritório"]
        Orchestrator["API + fila: recebe comandos e acompanha jobs"]
        Runtime["Worker isolado por escritório e conexão"]
        Adapter["Adaptadores por tribunal/sistema"]
        Vault["Cofre de certificados e sessões"]
        AdminUI --> Auth
        Auth --> Orchestrator
        Orchestrator --> Runtime --> Adapter
        Runtime <--> Vault
    end
    Court["Portal oficial do tribunal"]
    LegalOS -->|"solicitação automática autenticada"| Orchestrator
    Adapter <--> Court
    Runtime -->|"eventos e anexos normalizados"| OfficeAPI
```

O LegalOS envia uma solicitação autenticada automaticamente ao Box Lab C. O runtime executa a consulta permitida, normaliza os resultados no contrato v1 já existente e os envia ao LegalOS sem botão de importação manual. O Box Lab C mantém o painel central para operação por escritório; o LegalOS mostra ao cliente o estado e o resultado dentro do módulo Jurídico. Escritórios e usuários são vinculados por identidade e permissões, e cada runtime fica isolado.

## Componentes e limites de responsabilidade

1. **Painel operacional Box Lab C:** autenticação administrativa própria; visão por escritório, conexões, certificado (metadados), usuários/responsáveis, andamento, fila, última sincronização e falhas. Permite suporte operacional, pausa/revogação e diagnóstico auditado.
2. **Módulo Box no LegalOS:** a equipe do escritório conecta seus sistemas, acompanha a carteira e os jobs, resolve pedidos de reautenticação e consulta eventos/documentos no processo. O trabalho flui automaticamente após autorização e configuração inicial.
3. **Identidade e permissões:** cada escritório LegalOS tem um vínculo autenticado com um tenant Box Lab C. Cada conexão pertence a `organizationId`, sistema e responsáveis; cada job registra usuário iniciador ou política agendada. Administrador da plataforma vê andamento por escritório; administrador local vê apenas o próprio tenant.
4. **Orquestrador:** recebe comandos do LegalOS, cria jobs idempotentes, aplica limites e prioridades, retenta falhas transitórias e expõe estados `queued`, `running`, `partial`, `succeeded`, `needs_user` ou `failed`. A fila persiste em armazenamento durável, não em `Map` de processo.
5. **Runtimes de conexão:** cada perfil de sessão e segredo ficam isolados por escritório + conexão + sistema. Um runtime não compartilha cookies, certificados, diretórios de perfil ou memória com outro tenant. Workers não têm acesso irrestrito ao banco principal.
6. **Adaptadores:** um módulo por tribunal/sistema implementa autenticação, consulta, paginação incremental, captura de documentos e classificação de erros. Todos retornam o contrato v1; nenhum adaptador pode marcar sincronização parcial como completa.
7. **Ingestão LegalOS:** as rotas `/api/court-sync/import` e `/api/court-sync/{id}/documents` permanecem como fronteira de dados, chamadas automaticamente por identidade de conector vinculada a um escritório, com escopos mínimos, rotação/revogação e validação de tenant no servidor.
8. **Armazenamento e auditoria:** eventos e metadados no LegalOS; binários no armazenamento privado do LegalOS. O Box Lab C persiste conexões, jobs, cursores e estado técnico. Credenciais e cookies nunca entram em eventos, logs, analytics ou payloads de consulta.

## Autenticação, certificado e automação

- **Login persistente:** é possível manter uma sessão de navegador isolada no VPS e reutilizá-la entre ciclos, sem pedir login a cada consulta enquanto o portal aceitar a sessão. O Box deve monitorar expiração e retornar `needs_user` quando ela não for mais válida.
- **Reautenticação:** não é possível prometer login permanente. Expiração, OTP/2FA, CAPTCHA, confirmação do portal, revogação de sessão ou troca de política podem exigir ação humana. O painel deve pedir reautenticação somente para a conexão afetada e retomar a fila depois da validação.
- **Certificado A1:** só será armazenado se o fluxo do tribunal realmente exigir e o escritório autorizar. Guardar o arquivo e a senha em cofre de segredos com envelope encryption/KMS, chave separada por tenant, acesso temporário pelo runtime e auditoria. Nunca mostrar ou permitir download da chave privada no painel administrativo. Exibir apenas titular, emissor, validade e estado.
- **Alternativa de instalação:** oferecer runtime hospedado no VPS como padrão e agente local opcional para tribunais que dependam de certificado/cartão, navegador ou rede do escritório. Ambos usam o mesmo contrato e identidade de conector; não se envia cookie web do usuário ao adaptador.
- **Passo humano assistido:** quando o tribunal exigir ação manual, criar tarefa de autenticação; a pessoa abre uma sessão isolada e autentica no portal oficial. CAPTCHA ou controles antirobô não são contornados.

## Painel do administrador

O **painel operacional central do Box Lab C** é a visão da equipe LegalOS: escritórios conectados; conexões por tribunal/sistema; runtime saudável; autenticação pendente; metadados e validade de certificados; usuários responsáveis; andamento por pessoa/job; última sincronização; cobertura e erros. O administrador pode pausar/revogar uma conexão e inspecionar eventos técnicos auditados. Não vê senha, certificado bruto, cookie, conteúdo de processo nem arquivos por padrão.

Visão do escritório: responsáveis autorizados, sistemas conectados, processos abrangidos, status de cada job, eventos novos, anexos capturados/pendentes/falhos, próxima execução, botão de sincronizar e fluxo para reautenticar. O progresso é atribuível ao usuário que autorizou/iniciou a operação.

## Fluxo operacional esperado

1. Administrador do escritório cria uma conexão e escolhe tribunal/sistema.
2. Usuário autorizado confirma o acesso; o Box valida a sessão e, se necessário, cadastra certificado no cofre.
3. LegalOS agenda consulta de leitura para os processos permitidos; novas conexões começam com intervalo conservador configurável.
4. Worker consulta incrementalmente e registra cobertura de eventos e documentos.
5. Box envia metadados pelo contrato v1 e transfere cada binário em chamada separada.
6. LegalOS registra eventos e documentos de modo idempotente, ligados ao processo, e atualiza a linha do tempo.
7. Painel mostra sucesso, parcialidade, falha ou autenticação pendente. Retentativas não duplicam dados.

## Migração em entregas pequenas

### C1 — transformar o protótipo no hub Box Lab C

- Extrair da API atual as interfaces `ConnectorRuntime`, `CourtAdapter`, `JobQueue` e `LegalOSGateway` sem reescrever os adaptadores que já funcionam.
- Substituir `Map`/arquivo JSON como estado operacional por fila e persistência durável; preservar armazenamento local criptografado para modo de desenvolvimento.
- Substituir a chave global de ambiente por credencial de conector vinculada a escritório e com escopos mínimos.
- Evoluir o painel atual para autenticação administrativa e detalhe de **um** escritório piloto: conexão, certificado (metadados), responsáveis, jobs, progresso e erros.
- Criar o vínculo autenticado LegalOS ↔ Box Lab C e remover o botão/manualização de envio do fluxo normal.

### C2 — produção hospedada e fluxo automático

- Executar workers persistentes no VPS, com filas, isolamento de perfil, cofre de segredos, métricas, alertas e restauração após reinício.
- Fazer criação/agendamento de job e ingestão de eventos/anexos acontecerem automaticamente entre LegalOS e Box Lab C.
- Manter o fluxo de login assistido; comprovar expiração, reautenticação e retomada sem duplicação.
- Validar o fluxo de anexos pendentes usando o recibo TJSP/eproc existente antes de iniciar nova carga integral.

### C3 — multi-escritório

- Provisionar runtime isolado por conexão, políticas de capacidade, RBAC, auditoria e painéis separados por tenant.
- Medir isolamento entre escritórios, recuperação de sessão, revogação, rotação de segredo e comportamento em falha.
- Só então habilitar escritórios externos em piloto controlado.

### C4 — expandir tribunais

- Replicar tribunal por tribunal após cada adaptador passar comparação com o portal oficial, cobertura de documentos e teste de retentativa.
- Não anunciar todos os tribunais como operacionais por estarem listados no catálogo.

## Primeiro produto que pode ser chamado de Box Lab C

**Box Lab C1 = hub central autenticado + painel por escritório + TJSP/eproc em leitura + integração automática com o módulo Box do LegalOS + um escritório piloto + atualização recorrente e retentativas.** Inclui sessão persistente assistida e estados de reautenticação. Não promete acesso sem intervenção para sempre, não inclui peticionamento e não declara outros tribunais operacionais.

### Estado implementado no piloto local

- A página `/admin/box` já lista escritórios, metadados de certificados e recibos recentes de sincronização.
- Cada Box Lab pode registrar uma instalação estável e enviar heartbeat autenticado a cada 60 segundos com `court:sync`; o servidor associa o runtime ao escritório da chave.
- O painel mostra estado online/offline, estado de autenticação, adaptadores, modo de transferência automática e horários de contato/sincronização.
- O heartbeat não envia credenciais, arquivos de certificados, cookies, números ou conteúdo de processos. A sessão do tribunal ainda requer login assistido quando expira.
- Isto registra o runtime local atual; ainda não cria provisionamento central de sessões, gestão de chaves por escritório, fila hospedada ou isolamento multi-escritório no worker.

## Critérios de pronto para o piloto

- Um processo autorizado percorre consulta → contrato v1 → eventos → anexos → detalhe do processo no LegalOS sem importação manual.
- Repetir job ou reiniciar worker não duplica eventos nem arquivos.
- Anexos faltantes aparecem como pendentes/falhos e podem ser retentados; cobertura parcial é visível.
- Expiração de sessão pausa apenas aquela conexão, notifica o usuário e retoma após reautenticação.
- Dois escritórios de teste não conseguem ler nem alterar conexões, sessões, jobs ou documentos um do outro.
- Administradores veem saúde e metadados operacionais sem acesso ao segredo bruto ou ao perfil do navegador.
- A trilha identifica escritório, usuário/serviço, conector, processo, início/fim, estado e motivo de falha.
