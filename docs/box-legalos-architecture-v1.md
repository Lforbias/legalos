# Box dentro do LegalOS — arquitetura implementável v1

**Decisão de produto:** o Box é uma função do LegalOS. O LegalOS oferece configuração, autorização, acompanhamento e dados do processo. Um serviço de execução separado, o **Box Runtime**, acessa o tribunal, normaliza os resultados e os devolve ao LegalOS.

**Primeiro recorte:** um escritório piloto, TJSP/eproc, consulta somente de leitura, eventos e documentos. A mesma arquitetura poderá receber outros adaptadores depois que este fluxo passar de ponta a ponta. Peticionamento, vários tribunais, worker por usuário e automação sem reautenticação não fazem parte da primeira entrega.

## Arquitetura alvo da primeira entrega

```mermaid
flowchart TB
    Pessoa["Usuário do escritório"] --> LegalOS["LegalOS: conexão, cofre e acompanhamento"]
    LegalOS --> API["API do Box: recebe e agenda jobs"]
    API --> Fila["Fila persistente + estado do job"]
    Fila --> Worker["Worker isolado por conexão"]
    Worker --> Tribunal["TJSP/eproc: consulta somente leitura"]
    Tribunal --> Worker
    Worker --> Ingest["Ingestão autenticada no LegalOS"]
    Ingest --> Dados["Processo, eventos e documentos"]
```

O usuário configura a conexão no LegalOS e autoriza a primeira sessão. O LegalOS cria um job com `POST`; a API deriva o escritório da identidade autenticada, grava o job e o coloca na fila. Um worker isolado daquela conexão obtém os segredos necessários do cofre, consulta o tribunal, normaliza o resultado e chama as rotas de ingestão que já existem no LegalOS. `GET` fica para consultar estado e progresso; ele não deve criar trabalho.

## Responsabilidade de cada parte

| Parte | Responsabilidade | Informação que mantém |
|---|---|---|
| LegalOS | Tela do escritório, seleção de tribunal habilitado, autorização, processos e estado da sincronização | Escritório, usuários, permissões, conexão e recibos de sincronização |
| Cofre do LegalOS | Guardar material de autenticação cifrado e liberá-lo somente ao worker autorizado | Certificado A1, senha e, se realmente usado, segredo TOTP; nunca exibir segredo depois do cadastro |
| API do Box | Validar comandos, resolver identidade/tenant, criar jobs idempotentes, expor status e progresso | Estado operacional e referência ao segredo, sem senha, OTP ou certificado no payload do job |
| Fila e banco de jobs | Preservar pedidos, tentativas, progresso, cursores e estado de reautenticação após reinício | Jobs, tentativas, próxima execução e cursor incremental |
| Worker | Executar um job por conexão isolada, controlar sessão do navegador, classificar falhas e normalizar resultado | Perfil/cookies cifrados e estado técnico daquela conexão |
| Adaptador do tribunal | Executar a operação permitida no portal ou API oficial e devolver o contrato comum | Não escolhe escritório nem decide permissões |
| Ingestão LegalOS | Conferir escopo e tenant, persistir eventos/documentos de modo idempotente | Dados processuais no processo correto do escritório |

O servidor não pode confiar em `organizationId` enviado no corpo da requisição para decidir o escritório. O tenant vem da sessão ou credencial autenticada; o job recebe apenas uma referência de conexão que o usuário tem permissão para usar.

## Cofre, autenticação e sessão

- A tela de conexão pode estar no LegalOS. Isso não significa que segredo bruto deve ficar disponível ao frontend ou circular pela API do job.
- Na configuração inicial, o usuário conclui autenticação numa sessão assistida e isolada. Se o tribunal aceitar a sessão persistente, os ciclos seguintes reutilizam essa sessão; quando expirar, o job muda para `needs_user` e pede nova autorização.
- TOTP não é um código fixo para guardar. Se o portal usar autenticador compatível, o cofre guarda a **chave-semente TOTP** cifrada; o worker calcula um código de curta duração no momento do login. Códigos recebidos por e-mail/SMS, confirmação push, CAPTCHA ou outro desafio podem exigir ação da pessoa.
- Certificado A1 só entra no cofre quando o adaptador precisar dele. O arquivo e sua senha ficam cifrados, com acesso temporário e auditado pelo worker vinculado àquela conexão. Não são incluídos em logs, jobs, eventos ou chamadas ao navegador que atravessem o LegalOS sem proteção.
- Certificado A3/token físico não pode ser tratado como um arquivo A1 disponível na VPS. Para esse caso, a arquitetura precisará de agente local ou serviço de assinatura compatível; isso fica fora do primeiro recorte.
- Não há promessa de login permanente nem de dispensar políticas de autenticação do tribunal. O TJSP publica autenticação em dois fatores para o eproc e permite lembrar dispositivo/navegador frequente por período definido pelo próprio sistema. Referência: [manual oficial de acesso e 2FA do TJSP](https://www.tjsp.jus.br/download/EPROC/ManuaisPublicoExterno/MC_EPROC_AUXILIAR_JUSTICA%20EXTERNO-Acesso-ao-sistema_24-11-25.pdf).

## Jobs e operação

Contrato inicial: `process.lookup` somente de leitura. Um job guarda `connectionId`, processo autorizado, operação, chave de idempotência, estado, tentativa, cursor e horários. O segredo fica no cofre, fora do payload.

Estados que a interface apresenta: `queued`, `running`, `partial`, `succeeded`, `needs_user` e `failed`. Falhas de rede podem ter retentativa progressiva limitada; sessão expirada vai para `needs_user`; falha de documento aparece por anexo e não transforma uma captura parcial em sucesso completo.

O intervalo de sincronização é uma política por conexão. Para o piloto, começa manual e depois pode ser habilitado em intervalo conservador, como 15 minutos, somente após validar estabilidade e limites do portal. O Box usa cursor/evento externo e idempotência para não duplicar eventos ou arquivos.

## VPS brasileira: lugar do worker, não uma cura automática

Para testar o problema de rota dos EUA, hospedar o Box Runtime no Brasil é uma hipótese razoável. O primeiro teste usa apenas um worker, uma conexão e um processo autorizado. Não exige migrar o banco nem a aplicação LegalOS. Se a saída da VPS for bloqueada pelo tribunal, a mudança de país não resolve; se a consulta funcionar, o worker pode permanecer hospedado lá.

O serviço hospedado precisa fornecer navegador compatível com o adaptador e uma forma segura de o usuário completar a autenticação inicial. O worker não pode depender de uma janela Chrome invisível que ninguém consegue controlar. A sessão assistida será parte explícita do fluxo; a sincronização recorrente usa o perfil persistido enquanto continuar válido.

## O que já existe e o que está bloqueando a entrega

Já existem no repositório o Box Lab local, adaptador Playwright TJSP/eproc, contrato de resultado, fila local persistente, armazenamento local cifrado e rotas LegalOS para receber sincronizações e anexos. Uma consulta anterior ao TJSP/eproc retornou eventos reais, então não estamos começando do zero.

O que ainda impede chamar isso de recurso pronto:

1. O Box principal do produto está bloqueado por `BOX_AVAILABLE = false`; a UI e permissões de Box não estão liberadas aos escritórios.
2. O runtime atual é local e de uma instância. Não existe ainda API hospedada com identidade de conexão/tenant, cofre de produção e worker isolado por escritório.
3. No estado observado em 27/11/2026, a sessão local do TJSP não reconhecia uma aba do eproc; o Chrome mostrou `ERR_NETWORK_CHANGED`. A instância também não tinha `LEGALOS_API_URL`/chave configuradas, portanto não estava enviando heartbeat ou resultados ao LegalOS.
4. A consulta histórica encontrou eventos, mas a captura de anexos foi parcial. O piloto só pode ser aceito se a tela mostrar claramente documentos salvos, pendentes e falhos e se a repetição não duplicar dados.

Esses são bloqueios concretos e separados: recuperar uma consulta no ambiente disponível; configurar e comprovar a ingestão LegalOS; então hospedar o runtime. Criar uma VPS antes de fechar a ingestão só muda onde o bloqueio aparece.

## Entrega em etapas curtas

### Etapa 1 — fechar o vertical slice existente

- Retomar a autenticação TJSP/eproc no Box Lab atual e consultar o processo de teste autorizado já usado no projeto.
- Conferir eventos, baixar anexos pendentes em lotes e registrar as limitações por documento.
- Ligar o Box Lab ao LegalOS de desenvolvimento com uma API key de escopo mínimo, habilitar ingestão em desenvolvimento e comprovar `process.lookup → eventos → documentos → processo no LegalOS` sem duplicação.

### Etapa 2 — colocar o piloto no produto

- Expor no LegalOS uma conexão TJSP/eproc para um escritório piloto, atrás de feature flag por escritório.
- Persistir conexão/job no banco da aplicação; migrar a fila do arquivo local para fila transacional hospedada.
- Provisionar um worker remoto isolado no Brasil, mantendo a interface de autenticação assistida e o estado da sessão cifrado.
- Mostrar saúde, última consulta, cobertura, documentos pendentes e botão de reautenticação no processo/conexão.

### Etapa 3 — ampliar depois da prova

- Repetir com outros processos autorizados e acompanhar um ciclo recorrente.
- Só então oferecer outros tribunais; cada adaptador precisa passar o mesmo critério de login, eventos, anexos e recuperação.
- Cofre multi-escritório, A3/agente local, operação em escala e mais tribunais entram após o piloto validado, não como pré-requisitos inventados para começar.

## Critério de aceite do primeiro piloto

Um usuário autorizado conecta TJSP/eproc no LegalOS, conclui login assistido, dispara uma consulta, vê eventos e anexos vinculados ao processo correto, consegue distinguir sucesso parcial, retoma após reinício sem duplicação e recebe pedido de reautenticação quando a sessão expira. A execução recorrente só é habilitada depois desse ciclo manual passar.
