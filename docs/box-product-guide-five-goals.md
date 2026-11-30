# LegalOS Box — arquitetura visual e guia de entrega em cinco metas

**Propósito:** transformar a estrutura já funcional do Box Lab numa função demonstrável do LegalOS, sem reescrever o conector que já consultou o TJSP/eproc. Cada meta termina num produto utilizável; a meta seguinte parte desse produto.

**Recorte de entrega:** primeiro um escritório piloto, TJSP/eproc e operações somente de leitura: consultar processo, receber eventos e baixar documentos. Outros tribunais, peticionamento e expansão multi-escritório vêm depois de provar o fluxo.

## Legenda

| Cor | Significado |
|---|---|
| Azul | Já existe no repositório ou já foi demonstrado no laboratório |
| Vermelho | Está bloqueado, desligado ou falhando no estado atual |
| Laranja | Precisa ser implementado para o produto dentro do LegalOS |
| Verde | Resultado funcional / critério para considerar a meta concluída |
| Roxo | Expansão posterior ao primeiro piloto |

## Arquitetura: o que temos e para onde vamos

```mermaid
flowchart TB
  subgraph P["Produto LegalOS — experiência do escritório"]
    U["Usuário e administrador do escritório"]:::existing
    UI["LegalOS: processos, eventos e documentos"]:::existing
    CONN["Nova tela: tribunais e conexões do escritório"]:::planned
    VAULT["Novo cofre: certificados, senha e semente TOTP cifrados"]:::planned
    U --> UI
    UI --> CONN
    CONN --> VAULT
  end

  subgraph C["Controle e execução do Box"]
    ING["API LegalOS já existente: ingestão de sincronizações e anexos"]:::existing
    GATE["API do Box: autentica tenant, cria job e informa progresso"]:::planned
    DB["Nova fila/banco de jobs: tentativas, cursores e estado"]:::planned
    WORK["Novo Box Runtime: worker isolado por conexão"]:::planned
    ADAPTER["Adaptador existente: TJSP/eproc com Playwright"]:::existing
    SESSION["Sessão assistida e perfil persistente"]:::existing
    PORTAL["Portal oficial TJSP/eproc"]:::external
    GATE --> DB --> WORK --> ADAPTER --> PORTAL
    PORTAL --> ADAPTER --> WORK --> ING
    WORK --> SESSION
  end

  CONN -->|"POST cria job com connectionId; sem segredos no payload"| GATE
  VAULT -.->|"libera segredo ao worker autorizado"| WORK
  ING --> UI

  DISABLED["Bloqueio atual: BOX_AVAILABLE = false"]:::blocked
  NET["Bloqueio de teste observado: ERR_NETWORK_CHANGED / aba eproc não reconhecida"]:::blocked
  DISABLED -.-> UI
  NET -.-> PORTAL

  LATER["Depois do piloto: novos tribunais, workers por escritório, A3/agente local"]:::later
  WORK -.-> LATER

  classDef existing fill:#dbeafe,stroke:#2563eb,color:#0f172a,stroke-width:2px;
  classDef blocked fill:#fee2e2,stroke:#dc2626,color:#7f1d1d,stroke-width:2px;
  classDef planned fill:#ffedd5,stroke:#ea580c,color:#7c2d12,stroke-width:2px;
  classDef external fill:#f1f5f9,stroke:#64748b,color:#0f172a,stroke-width:2px;
  classDef later fill:#ede9fe,stroke:#7c3aed,color:#4c1d95,stroke-width:2px;
```

**Como ler:** azul não significa “pronto para vender”; significa que a peça existe ou funcionou no laboratório. Vermelho marca bloqueios verificados. Laranja são as mudanças que ligam essas peças dentro do produto. O Box Lab atual é local; o worker brasileiro só entra depois que o fluxo local → LegalOS estiver comprovado.

## O caminho do usuário quando estiver pronto

```mermaid
sequenceDiagram
  actor Pessoa as Usuário do escritório
  participant App as LegalOS
  participant Cofre as Cofre de conexão
  participant API as API e fila do Box
  participant Worker as Worker TJSP/eproc
  participant Tribunal as Portal oficial
  participant Dados as Processo no LegalOS

  Pessoa->>App: Escolhe TJSP/eproc e processo
  App->>API: POST cria job autenticado
  API->>API: Resolve escritório, autoriza, grava job idempotente
  API->>Worker: Entrega job da conexão
  Worker->>Cofre: Pede acesso temporário à credencial/sessão autorizada
  Cofre-->>Worker: Segredo cifrado liberado para esta conexão
  Worker->>Tribunal: Consulta somente de leitura
  Tribunal-->>Worker: Eventos e metadados de documentos
  Worker->>Tribunal: Baixa documentos em lotes
  Worker->>Dados: Envia eventos e anexos normalizados
  Dados-->>App: Atualiza linha do tempo e estado da sincronização
  App-->>Pessoa: Mostra progresso, cobertura e itens pendentes
```

Uma consulta que cria trabalho é `POST`. `GET` serve para ler estado e progresso. O escritório é resolvido pela sessão/chave autenticada no servidor; não se aceita como autoridade um `organizationId` enviado pelo navegador.

## Cinco metas; cinco entregas demonstráveis

| Meta | Produto funcional ao final | Trabalho principal | Critério para avançar |
|---|---|---|---|
| **1. Provar o conector** | Box Lab consulta um processo TJSP/eproc autorizado e mostra eventos/anexos, com falhas individuais visíveis | Restaurar acesso ao eproc; corrigir reconhecimento de página; comparar com portal; concluir a retrocarga de anexos pendentes ou marcá-los claramente | Uma consulta real funciona de novo; o resultado identifica cobertura completa/parcial e não duplica ao repetir |
| **2. Ligar Box e LegalOS** | No ambiente de desenvolvimento, uma solicitação chega do Box e eventos/documentos aparecem no processo correto do LegalOS | Configurar API key de escopo mínimo; habilitar ingestão em dev; usar contrato v1 já existente; persistir recibo; reconciliar resultado e processo | Fluxo completo `consulta → ingestão → timeline/documentos` comprovado com repetição idempotente |
| **3. Colocar o Box dentro do produto** | Administrador do escritório escolhe TJSP/eproc, cria conexão e acompanha jobs dentro do LegalOS | Substituir a flag global desligada por disponibilidade gradual por escritório; tela de conexão; catálogo de tribunais habilitados pelo admin; API `POST job` e `GET status`; permissões por usuário/processo | Um escritório piloto consegue iniciar e acompanhar consulta sem usar a interface separada do laboratório |
| **4. Cofre e execução hospedada** | Conexão persistente em worker no Brasil, com autenticação assistida e retomada após sessão válida | Cofre para A1/senha e semente TOTP se necessária; chave gerenciada fora do banco; worker e fila durável hospedados; sessão por conexão; reautenticação assistida; retentativas e agendamento conservador | Job sobrevive a reinício, usa somente a conexão autorizada, pausa em `needs_user` e retoma após autenticação humana |
| **5. Piloto apresentável e expansão controlada** | Produto habilitado para o escritório piloto, com painel de saúde, cobertura e suporte | Operar com 3–5 processos autorizados; verificar eventos e anexos; mostrar erros/pendências; auditoria; roteiro de suporte; decidir próximo tribunal pelo mesmo critério | Piloto repetível e demonstrável; nenhum sucesso parcial é rotulado como completo; expansão aprovada tribunal a tribunal |

## Guia de execução

### Meta 1 — recuperar o que já funcionou

1. Usar o Box Lab atual e o perfil TJSP/eproc existente.
2. Confirmar que o portal oficial abre e que a autenticação manual termina. Se a página não abre, guardar o erro de rede e resolver a rota/VPN antes de alterar o parser.
3. Consultar o processo de teste autorizado já usado no projeto, não um processo fictício.
4. Comparar número, classe, unidade, eventos e documentos com o portal.
5. Separar falha de login, evento ausente, PDF inválido e timeout de rede; são defeitos diferentes.

**Meta:** obter uma nova evidência completa e reproduzível, sem misturar o teste do tribunal com migração de VPS.

### Meta 2 — confirmar ingestão no LegalOS

1. Configurar o ambiente de desenvolvimento do LegalOS com `COURT_SYNC_INGEST_ENABLED=1`.
2. Criar uma chave de desenvolvimento com escopos mínimos para sincronização e documentos.
3. Configurar `LEGALOS_API_URL` e `LEGALOS_API_KEY` somente no processo Box local. Não colocar chave no HTML, no repositório nem em screenshot.
4. Enviar o resultado já capturado para um processo de teste existente no mesmo escritório.
5. Reenviar o mesmo resultado e confirmar que os eventos/documentos não se duplicam.

**Meta:** demonstrar a integração sem depender ainda de um portal de administração hospedado.

### Meta 3 — habilitar um escritório pelo LegalOS

1. Criar um estado de disponibilidade por escritório piloto; não mudar `BOX_AVAILABLE` global para todos.
2. No módulo Jurídico, adicionar “Conexões judiciais” com TJSP/eproc habilitado.
3. Mostrar conexão, sessão, última sincronização, status do job e cobertura.
4. Fazer o botão “Sincronizar agora” criar um `POST job`; guardar e mostrar o `jobId` retornado.
5. Manter o adaptador atual como motor do TJSP/eproc; a API do Box encaminha por `tribunal + sistema + operação`.

**Meta:** eliminar a dependência diária do usuário na página de laboratório.

### Meta 4 — cofre e VPS brasileira

1. Hospedar primeiro apenas a API/worker Box em uma VPS brasileira; não mover o banco nem o LegalOS inteiro por causa de uma hipótese de rede.
2. Testar o mesmo portal e o mesmo processo pela rede da VPS. Uma VPS pode melhorar a rota, mas IP de datacenter também pode ser bloqueado.
3. Dar ao worker um navegador persistente e isolado por conexão; oferecer sessão assistida para login/2FA.
4. Guardar material de autenticação cifrado. TOTP requer a semente do autenticador, não o código temporário. O worker gera o código no momento permitido e pede intervenção quando o portal exigir.
5. Agendar de 15 em 15 minutos apenas depois do fluxo manual ficar estável e os limites do portal serem conhecidos.

**Meta:** operação recorrente sem pedir login em toda consulta, mas com estado explícito de reautenticação quando a sessão expirar.

### Meta 5 — demonstrar e ampliar

1. Revisar 3–5 processos autorizados do escritório piloto.
2. Mostrar eventos completos/parciais, documentos salvos e documentos pendentes/falhos.
3. Reiniciar worker e repetir jobs para confirmar persistência e idempotência.
4. Usar o portal `/admin/box` para ver escritórios, runtime, conexão, sincronizações e falhas; completar ações administrativas que ainda faltarem.
5. Só então liberar outro tribunal ou mais escritórios, repetindo os critérios da Meta 1 e da Meta 5.

**Meta:** demo que mostra o ciclo funcionando e limites reais, em vez de uma tela bonita sem consulta concluída.

## Cofre: o que entra e o que não entra

- **Certificado A1:** arquivo e senha são segredos de alto impacto. Cifrar no servidor, separar chave mestra da base de dados, limitar leitura ao worker daquela conexão e auditar acesso. Nunca registrar segredo ou código em log.
- **TOTP:** armazenar a semente cifrada quando o tribunal oferecer esse tipo de segundo fator. Gerar o OTP dentro do worker; expor ao usuário apenas estado e solicitação de ação, não a semente.
- **Sessão/cookies:** guardar no perfil isolado do worker e cifrar o volume persistente. Não compartilhar perfil entre escritórios.
- **A3/token físico:** não presumir que pode ser copiado à VPS; planejar agente local/assinatura remota em etapa específica.
- **Demo acelerada:** usar escritório de teste, processo autorizado e login assistido. Não desligar autorização por tenant nem armazenar certificado real em arquivo `.env`, screenshot ou commit. Isso mantém o caminho rápido sem comprometer credenciais de cliente.

## O que não vamos construir antes do primeiro piloto

- Vários motores/tribunais ao mesmo tempo.
- Peticionamento, upload ou qualquer alteração no processo judicial.
- Pool de workers para volume alto, autoscaling ou alta disponibilidade.
- Suporte a A3/token físico via VPS.
- Um sistema completo de gestão de certificados para todos os clientes antes de uma conexão TJSP/eproc funcionar de ponta a ponta.

## Estado inicial e primeiro bloqueio

O repositório já contém o laboratório, o adaptador Playwright TJSP/eproc, fila local persistente, normalização e endpoints de ingestão do LegalOS em [`src/app/api/court-sync`](../src/app/api/court-sync). O produto mantém o Box bloqueado por `BOX_AVAILABLE = false` em [`src/lib/box-retirement.ts`](../src/lib/box-retirement.ts). No estado observado em 27/11/2026, a sessão do laboratório não reconheceu uma aba do eproc e a janela do Chrome mostrou `ERR_NETWORK_CHANGED`; também faltava configuração de envio ao LegalOS no processo Box ativo.

Portanto, a ordem de menor retrabalho é: **Meta 1 → Meta 2 → Meta 3 → Meta 4 → Meta 5**. A VPS é a Meta 4, não um pré-requisito para corrigir a Meta 1 nem uma substituta para provar a Meta 2.
