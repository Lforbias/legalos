# Contrato de sincronização judicial — v1

Este contrato é a fronteira entre os adaptadores dos tribunais (Box Lab/conector local) e o LegalOS. O adaptador conhece a tela e o fluxo do tribunal; o LegalOS recebe o mesmo formato para eproc, PDPJ e outros sistemas.

O contrato descreve uma **sincronização de leitura**. Não autoriza peticionamento, ciência, alteração de dados no tribunal ou tratamento como histórico completo quando a cobertura for parcial.

O schema executável está em [`box-lab-ui/contracts/process-sync-result.schema.json`](../box-lab-ui/contracts/process-sync-result.schema.json). O conversor do formato atual do Box Lab está em [`box-lab-ui/contracts/normalize-process-sync.mjs`](../box-lab-ui/contracts/normalize-process-sync.mjs).

## Como entender

- **Processo**: identificação do caso retornado pelo tribunal.
- **Evento**: uma movimentação oficial, identificada por `externalId` estável dentro daquele processo e tribunal.
- **Documento**: metadados e estado do anexo associado a um evento. O conteúdo binário não vai dentro do JSON.
- **Sincronização**: informa o que foi consultado, o que está completo e o que ainda precisa de retentativa.

## Formato resumido

```json
{
  "contractVersion": "1.0",
  "sync": {
    "syncId": "sync_20261124_1432_a1b2c3",
    "status": "partial",
    "startedAt": "2026-11-24T19:32:00Z",
    "completedAt": "2026-11-24T19:34:12Z",
    "cursor": "opaque-court-cursor-or-null",
    "coverage": { "events": "complete", "documents": "partial" },
    "counts": { "events": 74, "documents": 63, "downloaded": 9, "pending": 0, "failed": 54 }
  },
  "process": {
    "processNumber": "4013829-85.2025.8.26.0007",
    "court": { "tribunal": "TJSP", "system": "EPROC", "degree": "1G" },
    "class": "Procedimento Comum Cível",
    "competence": "Cível",
    "status": "MOVIMENTO",
    "courtUnit": "1ª Vara Cível",
    "filedAt": "2025-10-21T18:06:34-03:00",
    "retrievedAt": "2026-11-24T19:34:12Z"
  },
  "events": [{
    "externalId": "71",
    "occurredAt": "2026-11-16T07:29:39-03:00",
    "title": "Publicado no DJ Eletrônico",
    "description": "Refer. aos Eventos: 63, 64",
    "documentIds": []
  }],
  "documents": [{
    "externalId": "eproc-doc-71-abc123",
    "eventExternalId": "71",
    "label": "DESPADEC1",
    "fileName": "71_DESPADEC1.pdf",
    "mediaType": "application/pdf",
    "sizeBytes": null,
    "sha256": null,
    "retrievalStatus": "failed",
    "error": { "code": "INVALID_PDF_RESPONSE", "message": "O tribunal retornou HTML no lugar do PDF." }
  }]
}
```

O exemplo mostra uma sincronização **parcial**: os eventos podem estar completos enquanto alguns documentos falham. Isso não deve ser apresentado como “tudo sincronizado”.

## Regras de identidade e repetição

1. `processNumber` é normalizado para CNJ, mas preservamos também a forma original apresentada pela fonte se necessário para diagnóstico.
2. `event.externalId` deve ser o identificador estável do evento no tribunal. A chave interna de deduplicação é a combinação de tribunal, sistema, processo e identificador externo.
3. `document.externalId` é estável para o documento no tribunal; não usar somente rótulo como `PET1`, pois o mesmo rótulo pode aparecer várias vezes.
4. Repetir uma sincronização atualiza o registro externo existente; não cria cópias de eventos nem documentos.
5. `cursor` é opaco e pertence ao adaptador. O LegalOS guarda e devolve o cursor sem interpretar seu conteúdo.
6. `documentIds` contém os `externalId` dos documentos associados ao evento; documento sem evento pode usar `eventExternalId: null`.

## Estados

| Campo | Valores | Significado |
|---|---|---|
| `sync.status` | `complete`, `partial`, `failed` | Resultado geral da sincronização |
| `coverage.events` | `complete`, `partial`, `unknown` | Quanto do histórico de eventos foi confirmado |
| `coverage.documents` | `complete`, `partial`, `unknown` | Quanto dos anexos foi examinado/baixado |
| `retrievalStatus` | `downloaded`, `pending`, `failed`, `not_available` | Situação da obtenção do binário no tribunal |

`downloaded` significa que o adaptador local capturou bytes e calculou o hash; **não** significa que o LegalOS já os persistiu. O binário é enviado em uma requisição separada usando o ID interno do recibo + `document.externalId` e autenticando o dispositivo/conector local. JSON não carrega Base64 nem URL temporária do tribunal. A primeira implementação limita cada anexo a 8 MB.

Para um documento ser considerado persistido no LegalOS, o servidor confere assinatura/formato, tamanho e `sha256`, grava o arquivo e só então confirma o recebimento. A sincronização pode ficar parcial enquanto houver documentos `pending` ou `failed`.

## Rotas locais implementadas

- `POST /api/court-sync/import` recebe `{ "caseId": "...", "result": <contrato v1> }` ou `{ "result": <contrato v1> }` com Bearer API key e escopo `court:sync`. Confere a organização, visibilidade e número CNJ, grava os eventos com chave externa e retém o manifesto de anexos. Responde com o ID interno da sincronização.
- `POST /api/court-sync/{courtSyncId}/documents` recebe multipart com `file` e `externalDocumentId`. Só aceita um anexo listado como `downloaded` naquele recibo; confere tamanho, assinatura/tipo e SHA-256, grava no armazenamento privado, registra a versão `COURT` e liga o documento ao evento.
- As duas rotas exigem `COURT_SYNC_INGEST_ENABLED=1` e permanecem desligadas por padrão. Aceitam sessão same-origin para uso manual ou Bearer API key. Para o conector, use uma chave separada com escopos `court:sync` e `court:documents:write`; as permissões do criador continuam valendo e a chave pode ser revogada na tela de Integrações. Nunca passe cookies da sessão web ao conector.

## Mapeamento inicial para o LegalOS

| Contrato | Modelo LegalOS | Observação |
|---|---|---|
| `process.processNumber` | `Case.number` | Só preencher processo já vinculado/criado pelo usuário; não criar casos silenciosamente nesta primeira entrega. |
| `process.court.system` | `Case.courtSystem` | Guardar código normalizado; não usar texto de tela como identificador. |
| unidade/tribunal/classe | `Case.court`, `Case.courtUnit`, campos disponíveis | Atualizar apenas os campos cobertos e conforme regra de precedência do cadastro. |
| `events[]` | `CaseEvent` | `source: IMPORTED`; `externalKey` recebe identidade composta estável; `kind` indica movimento judicial. |
| `documents[]` + binário | `CourtSync.documentManifest` + `Document` + `DocumentVersion` + `CaseEventDocument` | O manifesto retém estado e erros para retentativa; o documento só passa a `Document` depois da transferência e validação do binário. `Document.externalKey` recebe identidade externa e `DocumentVersion.source` é `COURT`. |
| `sync.cursor` e cobertura | estado de sincronização do conector | Persistir por organização + conexão + processo; status parcial e erros precisam ficar visíveis. |

## Pontos que o contrato deixa explícitos antes de ligar o LegalOS

- A migração aditiva prepara a unicidade de `CaseEvent` por organização/processo/chave externa e uma relação explícita evento-documento. Ela foi aplicada ao Postgres Docker local novo, sem registros anteriores; isso não audita um banco existente nem produção. Em banco com dados, a migração aborta sem apagar linhas se encontrar chaves duplicadas.
- A função `ingestCourtSync` e a rota autenticada de importação persistem os eventos e o manifesto dos anexos. A rota de documento já valida e persiste o binário, registra a versão `COURT` e grava a ligação `CaseEventDocument`.
- O serviço de documentos do LegalOS limita uploads a 8 MB; a ingestão precisa aplicar esse limite ou aprovar uma política de documentos grandes antes do piloto.
- A API do Box Lab guarda `downloadPath` local; esse caminho não faz parte do contrato entre conector e LegalOS. O conector transfere os bytes por endpoint autenticado do LegalOS, sem compartilhar caminho local, cookie ou segredo do tribunal.
- O Box principal segue desativado. A primeira integração deve ficar atrás de feature flag e usar os serviços atuais de caso/documento, sem reativar rotas antigas automaticamente.

## Primeiro aceite

Antes de uma tela oficial ou sincronização em produção, um fixture baseado no resultado já existente das 14h32 deve:

1. validar contra o JSON Schema (a validação completa do schema ainda é uma etapa separada; o conversor e suas regras principais já têm testes de unidade);
2. representar 74 eventos e 63 documentos sem afirmar que todos os arquivos foram capturados;
3. manter os 54 anexos com falha identificados e retentáveis;
4. ser repetível sem duplicar eventos/documentos;
5. enviar um PDF capturado em uma requisição multipart e conferir tamanho, tipo e SHA-256 no LegalOS;
6. não conter senha, certificado, cookie, sessão do navegador ou link temporário do eproc.

Esse aceite usa o resultado já coletado; não exige uma nova consulta completa ao tribunal.

## Estado do primeiro conversor

O conversor foi aplicado ao recibo local já existente de 24/11, às 14h32. Ele produziu 74 eventos e 63 documentos, preservando a cobertura completa dos eventos e marcando a sincronização como parcial: 9 documentos capturados e 54 com falha. O conteúdo do processo não foi gravado como fixture no repositório.
