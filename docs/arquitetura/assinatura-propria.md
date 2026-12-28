# Assinatura eletrônica própria do LegalOS (v1)

Novo provedor `provider = "LEGALOS"` em `SignatureRequest`, ao lado de `MANUAL` e `ASSINA_AI`. Reaproveita o pedido, o status, o prazo de cobrança (alerta em `/alertas`), a tela `/assinaturas`, Documentos, o e-mail (`sendMailSafe`) e o WhatsApp do escritório (`getTransport`). Nenhum canal novo.

## O que a v1 entrega (e o que não entrega)

Assinatura **eletrônica simples, com elementos de avançada leve**, no sentido do art. 4º, I e II, e do art. 10, § 2º, da MP 2.200-2/2001 e da Lei 14.063/2020: as partes aceitam usar meio não ICP-Brasil e o escritório guarda evidências suficientes para demonstrar autoria e integridade.

Entrega: link único por signatário; leitura do PDF; aceite explícito e nome digitado como manifestação de vontade; código de 6 dígitos enviado ao e-mail ou WhatsApp cadastrado (prova de **posse do canal**, não de identidade civil); registro de data/hora UTC, IP, user-agent, canal, SHA-256 do PDF original e hash do código; trilha de eventos append-only encadeada por hash; PDF selado com página de certificado e SHA-256 do arquivo final, guardado em Documentos; página pública de verificação.

Não entrega por padrão: assinatura qualificada (certificado ICP-Brasil, presunção de validade do art. 10, § 1º, da MP 2.200-2); verificação de identidade civil (opcional por pedido: ver "Verificação de identidade" abaixo; nunca biometria automática); carimbo do tempo de terceiros (a data vem do relógio do servidor); rubrica em posição específica da página; garantia de aceitação em todos os juízos ou órgãos. Para atos que exigem assinatura qualificada (ex.: alguns cartórios, escrituras, certos órgãos) ou quando houver risco real de o signatário negar a autoria, usar a Assina AI ou certificado ICP-Brasil. Para procuração *ad judicia* e contrato de honorários, a assinatura eletrônica simples/avançada é admitida; o ônus de provar autoria, se contestada, é de quem a invoca, e é para isso que existem as evidências acima.

## Modelo de dados (migração `20270223000000_signature_legalos`)

- `signature_requests` (já existe): novas colunas `document_id` (Documento PDF original), `document_sha256`, `sequential` (ordem de assinatura), `expires_at`, `expired_at`, `final_document_id` (PDF selado), `final_sha256`, `sealed_at`. `signer_name/email/phone` guardam o 1º signatário (a lista e os alertas continuam funcionando). Expirou → `status = CANCELED` + `expired_at` preenchido (não mexe no enum usado por Assina AI/MANUAL).
- `signature_signers`: um por pessoa. `position`, nome, e-mail, telefone, CPF (opcional), `channel` (`EMAIL`/`WHATSAPP`), `status` (`PENDING`/`SIGNED`/`REFUSED`/`EXPIRED`/`CANCELED`), `token_hash` (SHA-256 do token; o token em si nunca é guardado), `token_expires_at`, `token_used_at`, desafio do código (`code_salt`, `code_hash`, `code_expires_at`, `code_attempts`, `code_sent_count`, `code_verified_at`), manifestação (`typed_name`, `consent_text_hash`), `signed_at`, `signed_ip`, `signed_user_agent`.
- `signature_events`: trilha **append-only** (trigger no banco bloqueia UPDATE e DELETE direto; só a exclusão em cascata do escritório passa). Cada evento tem `prev_hash`/`hash` (cadeia SHA-256 por pedido). Tipos: `CREATED`, `SENT`, `OPENED`, `CODE_SENT`, `CODE_VERIFIED`, `CODE_FAILED`, `SIGNED`, `REFUSED`, `CANCELED`, `EXPIRED`, `LINK_REISSUED`, `COMPLETED`, `SEALED`.
- Toda mutação relevante também grava em `audit_logs` (`signature.legalos.*`).

## Fluxo

1. **Pedido** (`POST /api/assinaturas/legalos`, multipart): escolhe um Documento PDF do cliente/processo (`documentId`) ou envia um PDF (guardado antes em Documentos). Confere `%PDF-`, ≤ 8 MB, abre com pdf-lib (rejeita criptografado/corrompido, máx. 300 páginas), calcula SHA-256. 1–10 signatários, ordem opcional. Cria tokens (32 bytes aleatórios, base64url), envia e-mail/WhatsApp (só o 1º se for sequencial; o próximo recebe quando o anterior assina). Se o e-mail não saiu de verdade (driver de console), o link é mostrado ao advogado para enviar por outro meio.
2. **Link** `/assinar/[token]` (público, `no-store`, `noindex`): busca por hash do token; mostra título, escritório, PDF (iframe para `/assinar/[token]/documento`), resumo e quem já assinou. Registra `OPENED` (uma vez por dia por signatário, para não inflar a trilha).
3. **Aceite**: nome digitado (deve ser compatível com o nome cadastrado: ignora caixa/acentos), caixa de ciência e concordância, botão "Receber código".
4. **Código**: 6 dígitos (`crypto.randomInt`), hash salgado, validade 10 min, 5 tentativas, reenvio máx. 5 por link e intervalo mínimo de 60 s, comparação com `timingSafeEqual`, rate limit por IP e por token. Excesso de tentativas invalida o código (novo código exigido).
5. **Assinar**: transação com `SELECT … FOR UPDATE` no signatário; só assina se o código foi verificado, o token não foi usado, não expirou e (se sequencial) é a vez dele. Grava evidências, marca `token_used_at` (uso único). Se todos assinaram: pedido `SIGNED`, evento `COMPLETED`, sela o PDF.
6. **Selagem**: pdf-lib anexa a página de certificado (signatários, datas UTC, IP, canal, hash do código, SHA-256 do original, ID do pedido, URL e QR de verificação), calcula SHA-256 do arquivo final e guarda em Documentos (cliente/processo) com `externalKey = "legalos-signed:<pedido>"` (mesmo padrão do PR 167: chave idempotente + conferência por SHA-256). Reexecutar não duplica. Rede de segurança: a rotina `/api/cron/assinatura-propria` refaz selagens que falharam.
7. **Verificação** `/verificar/[id]` (público): situação, hash do arquivo final e dos originais, signatários (e-mail/CPF mascarados) e campo para conferir um PDF: o hash é calculado **no navegador** (nada é enviado) e comparado.
8. **Ciclo de vida**: recusar (signatário, com motivo opcional), cancelar (advogado; revoga todos os links), expirar (prazo padrão 15 dias; cron grava `EXPIRED`), reenviar link (gera token novo, invalida o anterior, conta como cobrança: `lastReminderAt`/`remindersCount`; é o "lembrete"), conclusão só quando todos assinam. O alerta de atraso existente (`isSignatureOverdue`) já cobre os pedidos LEGALOS por usarem as mesmas colunas.

## Segurança

Token só como hash; nunca em log, auditoria ou evento. Respostas públicas com `Cache-Control: no-store`, `X-Robots-Tag: noindex`, `Referrer-Policy: no-referrer`. Server Actions (verificação de origem do Next = CSRF). Sem URL fornecida pelo usuário (nada de SSRF: o PDF vem do armazenamento interno). Tudo filtrado por `organizationId`; permissões `documents:read/write` via `assertCan`. Mensagens de erro públicas genéricas para token inexistente/expirado (sem enumerar). IP vem de `x-forwarded-for` (como no resto do sistema: depende do proxy reverso do deploy).

## Riscos jurídicos e limites assumidos

- Código por e-mail/WhatsApp prova posse do canal, não identidade: o advogado deve conferir que e-mail/telefone são do cliente (idealmente o já cadastrado).
- A data/hora é do servidor, sem carimbo do tempo de terceiros: boa evidência, não prova pública imune a contestação.
- A página de certificado é parte do PDF selado, mas o PDF selado **não tem assinatura criptográfica incorporada**; a integridade se prova pelo SHA-256 registrado no banco e na página de verificação.
- Aceite do uso de meio eletrônico (art. 10, § 2º) deve constar do contrato/procuração ou do próprio texto de ciência que o signatário aceita (texto fixo, versionado por hash em `consent_text_hash`).
- Menores/incapazes, assinatura por representante e atos solenes ficam por conta do advogado.

## Próximos passos (fora da v1)

Certificado ICP-Brasil (assinatura PAdES do PDF selado), reconhecimento facial com fornecedor homologado e base oficial (a selfie guiada atual é só indício), carimbo do tempo de terceiros (ICP-Brasil/TSA), desenho de rubrica em posição específica da página, lembrete automático agendado (hoje o lembrete é o reenvio manual + alerta de atraso), assinatura de DOCX gerado por modelo (hoje só PDF), 2º fator por WhatsApp separado do canal do link.


## Verificação de identidade (opcional por pedido: "exigir documento")

Campo `signature_requests.require_identity`. Quando ligado, todo signatário precisa ter **CPF cadastrado** (o OCR compara com ele) e o servidor precisa da chave do cofre (`CERT_ENCRYPTION_KEY`); sem isso o pedido não é criado.

### Fluxo

1. Na página `/assinar/[token]`, antes de pedir o código, aparece a etapa **"Confirme sua identidade"**: foto da frente (e do verso, se houver) do RG/CNH e uma selfie, com o **aviso de privacidade** (base legal, OCR local, selfie analisada no aparelho sem enviar a terceiros, prazo, direito à exclusão) que o signatário precisa marcar. O navegador reduz a foto (lado maior 1800 px, JPEG) antes de enviar. Sem as imagens, `signPublic` recusa a assinatura.
2. `POST /assinar/[token]/identidade` (multipart; mesma origem; `Content-Length` obrigatório e ≤ 9,6 MB). O serviço confere o **tipo real** (assinatura do arquivo: só JPEG/PNG; nunca o nome nem o `Content-Type`), ≤ 3 MB por imagem, lado menor ≥ 480 px, ≤ 9000 px e ≤ 40 MP, estado do link (válido, vez do signatário) e limites (`signatureIdentity`: 8 envios válidos por link/15 min, `signatureIdentityIp`: 30 por IP/15 min; no máximo 6 envios por signatário).
3. **OCR local**: o mesmo `extractText` já usado em Documentos (tesseract no próprio servidor, sem serviço externo; as imagens passam por um arquivo temporário apagado em seguida; no máximo 2 leituras simultâneas, fila curta). O texto lido **não é guardado**: só o resultado da comparação (CPF lido/confere, nome encontrado %, `MATCH` | `REVIEW` | `UNAVAILABLE`). O CPF precisa ter dígitos verificadores válidos e ser igual ao cadastrado; o nome tolera caixa, acento, partículas e 1 letra errada do OCR, mas exige primeiro e último nome. O signatário **não vê** o resultado (evita servir de oráculo para tentar CPFs).
4. **Cofre**: cada imagem é cifrada com AES-256-GCM (`sealBytes`, chave `CERT_ENCRYPTION_KEY`, o mesmo padrão dos certificados) e gravada em `STORAGE_DIR/<org>/<arquivo>`; no banco ficam o SHA-256 do original, tipo e tamanho (`signature_identity_files`). Um segundo envio antes da revisão **substitui** o anterior (as imagens antigas são apagadas do disco).
5. **Assinatura**: o signatário assina normalmente (nome + código). A assinatura fica registrada, mas o **pedido não conclui** (`SIGNED`/selagem) enquanto houver identidade sem aprovação (`allIdentityApproved`). Pedido assinado por todos e aguardando revisão **não expira**.
6. **Revisão do advogado** (`documents:write`, aba Assinaturas → "Conferir identidade"): vê o resultado do OCR ("Conferido pelo OCR" / "Precisa de revisão" / "OCR indisponível: precisa de revisão"), abre as imagens sob demanda (rota autenticada `/api/assinaturas/legalos/identidade/[fileId]`, decifra em memória, confere o hash, `no-store`, CSP `sandbox`, cada abertura vai para a auditoria), e **aprova ou reprova**. Aprovar exige marcar "conferi o documento e a selfie"; reprovar exige motivo. Abaixo do OCR aparece a **"Sugestão da máquina"** da selfie guiada (prova de vida e semelhança com o documento), só como indício. A decisão é sempre humana: nem `MATCH` nem semelhança alta aprovam sozinhos, nem semelhança baixa reprova sozinha. Ao aprovar a última pendência, o pedido conclui e o PDF é selado. Reprovar **anula a assinatura** daquele signatário (volta a pendente), derruba o link antigo e reenvia um novo (as imagens reprovadas são apagadas em 30 dias).
7. **Trilha** (`appendEvent`, encadeada por hash): `IDENTITY_SUBMITTED` (resultado do OCR, relatório facial `face` com `source: "browser"`, hash de cada arquivo, hash do aviso aceito, IP/UA), `IDENTITY_APPROVED`, `IDENTITY_REJECTED` (`signatureVoided`), `IDENTITY_PURGED`. A página pública de verificação mostra só `IDENTITY_APPROVED`; envio, reprovação e exclusão ficam restritos ao escritório.
8. **PDF selado**: o certificado de cada signatário traz o resultado do OCR, quem aprovou e quando, o SHA-256 de cada imagem, o resultado da selfie guiada (quando houve) e a frase de que a conferência do rosto e a decisão final foram de pessoa do escritório e o resultado automático é só indício. Os hashes permanecem mesmo depois de as imagens serem apagadas.

### LGPD

- **Finalidade**: conferir a identidade de quem assina um documento específico. Não é usada para outra coisa (nem treino, nem cadastro).
- **Base legal** indicada no aviso: art. 7º, V (procedimentos preliminares/execução de contrato) e VI (exercício regular de direitos em processo). Com a **selfie ao vivo** o aparelho do signatário extrai um descritor do rosto (dado biométrico, **sensível**, art. 11) para medir a semelhança com o documento. O descritor **não é enviado nem guardado**: só a selfie (imagem, como antes) e as notas (prova de vida e semelhança, 0–100) seguem para o servidor. Mesmo assim isso exige **análise do encarregado/jurídico, RIPD e revisão do aviso** (texto atualizado nesta versão) antes do uso em produção; o signatário pode recusar a câmera guiada e enviar foto da galeria. **Recomenda-se que o encarregado/jurídico revise o texto do aviso e registre a operação** (RoPA).
- **Minimização**: só frente/verso e selfie; texto do OCR descartado; resultado e hashes são o que sobra.
- **Retenção** (apagamento do conteúdo; hashes, resultado e decisão ficam): aprovadas = `IDENTITY_RETENTION_DAYS` (padrão **365**, mín. 30, máx. 1825) após a aprovação; reprovadas = 30 dias; enviadas e nunca revisadas = 90 dias, ou 30 dias após o pedido ser encerrado (cancelado/expirado/recusado), ou imediatamente se o pedido for excluído. A rotina `/api/cron/assinatura-propria` (`runLegalosMaintenance`) aplica; cada exclusão grava `IDENTITY_PURGED` e auditoria.
- **Direitos do titular**: botão "Apagar imagens agora" (por conferência) atende pedido de exclusão; o escritório informa sobre os dados com a tela de revisão e a auditoria de aberturas.
- **Segurança**: cifra em repouso (cofre), acesso só por sessão do escritório dono com `documents:write`, rate limit de abertura por pessoa, nenhuma imagem em log, URL ou cache. Backups do `STORAGE_DIR` contêm as imagens (cifradas): a mesma chave precisa estar protegida e a retenção dos backups deve ser compatível com o prazo acima.

### O que a verificação prova — e o que não prova

Prova (somada à posse do canal e ao código): que quem usou o link enviou fotos de um documento cujo texto traz o CPF e o nome cadastrados (quando `MATCH`), que as imagens não mudaram desde o envio (SHA-256 na trilha e no certificado) e que uma pessoa identificada do escritório olhou o documento e a selfie e aprovou, em data/hora registrada.

**Não prova**: que o documento é **autêntico** (não detecta falsificação, montagem nem foto de foto; o OCR só lê texto); que o **rosto da selfie é o do documento** nem que a selfie é ao vivo (a selfie guiada dá um **indício**: prova de vida simples e semelhança calculada **no aparelho de quem assina**, passível de adulteração por quem controla o navegador e sem validade pericial; a comparação que vale é a visual, de quem aprova); que o CPF/nome do cadastro foram informados corretamente pelo advogado (o OCR confere contra o cadastro, não contra a Receita Federal); que o signatário não foi coagido ou usou imagens de terceiro. Para risco alto de fraude use certificado ICP-Brasil, validação biométrica com base oficial (ex.: gov.br/SERPRO) ou a Assina AI.

### Limitações conhecidas

OCR de foto de celular pode falhar (resultado vira "precisa de revisão", nunca aprovação); só JPEG/PNG (HEIC precisa ser convertido; o navegador do celular costuma converter quando o campo só aceita JPEG/PNG); em assinatura em ordem, o próximo signatário recebe o link ao assinar o anterior, antes da aprovação dele (se reprovado, só a assinatura dele é anulada); com várias instâncias do servidor o limite de envios (em memória) e o `STORAGE_DIR` local precisam ser compartilhados (mesma limitação do restante do sistema).

Certificado ICP-Brasil (assinatura PAdES do PDF selado), selfie e documento com foto, carimbo do tempo de terceiros (ICP-Brasil/TSA), desenho de rubrica em posição específica da página, lembrete automático agendado (hoje o lembrete é o reenvio manual + alerta de atraso), assinatura de DOCX gerado por modelo (hoje só PDF), 2º fator por WhatsApp separado do canal do link.


## Selo ICP-Brasil e carimbo do tempo (v1.1)

**O que faz.** Opcional por escritório (tela Assinaturas > "Selo ICP-Brasil e carimbo do tempo"). Ao concluir o pedido, o PDF selado do LegalOS (páginas de certificado + QR) recebe uma **assinatura digital PAdES** (`adbe.pkcs7.detached`, SHA-256, cadeia do certificado embutida) feita com o **certificado A1 do cofre** escolhido. Se houver servidor de carimbo do tempo configurado, o token **RFC 3161** é embutido na assinatura (PAdES-T), depois de conferir imprint e nonce. O leitor de PDF (Adobe etc.) mostra o painel de assinaturas; a página `/verificar/[id]` mostra titular, emissor, série e horário do carimbo.

**Segurança.**
- **Enviar o A1**: a própria seção do selo tem o formulário (arquivo `.pfx`/`.p12` até 100 KB + senha + nome). Exige verificação em duas etapas na conta, `certificates:manage` e `certificates:sign`; o arquivo e a senha ficam cifrados (`CERT_ENCRYPTION_KEY`), o uso entra na auditoria (`certificate.upload`) e "Remover" apaga o material (`certificate.revoke`) e desliga o selo se era o escolhido. O certificado entra como "somente consulta" e só serve a este selo. O menu antigo "Certificados" pertencia ao módulo judicial retirado: com ele fora do ar, `can("certificates:*")` nega tudo, por isso o selo confere as permissões direto no perfil (`canAdminSeal`). Os testes de integração rodam com o Box ligado por mock; `signature-seal-upload.test.ts` usa a política real.
- Escolher o certificado exige `certificates:manage` **e** `certificates:sign`, equivale a autorizar o uso automático só para este selo, e cada uso gera `certificate_usages` + auditoria. O certificado é aberto só em memória (`CERT_ENCRYPTION_KEY`); vencido/revogado nunca é usado.
- URL do carimbo: https obrigatório, sem usuário/senha, sem rede interna (SSRF), sem redirecionamento, timeout de 10 s e resposta limitada a 256 KB.
- Falha do selo/carimbo: a rotina automática **não entrega o PDF sem o selo** (tenta de novo); o botão manual do advogado entrega o selo simples do LegalOS e grava o aviso em `icp_note`.

**O que isto NÃO é.**
- Só o **escritório** assina com ICP-Brasil. A assinatura dos clientes continua eletrônica simples/avançada leve (Lei 14.063/2020), não ICP.
- O verificador oficial do ITI (validar.iti.gov.br) só tratará a cadeia como ICP-Brasil se o A1 for de uma AC credenciada; a conformidade total com as políticas AD-RB/AD-RT (atributos de política, validação de revogação) não é garantida nesta versão: confira no verificador antes de depender disso em juízo.
- Carimbo do tempo **com valor ICP-Brasil exige contratar uma Autoridade de Carimbo do Tempo credenciada** e informar o endereço dela; um servidor gratuito dá prova extra, mas sem o selo oficial.
- Não há ainda "o signatário assina com o próprio certificado" (A3/nuvem exigem fluxo interativo de cada fornecedor); fica para uma próxima etapa.

**Banco.** Migração `20270224000000_signature_icp`: tabela `signature_settings` e colunas `icp_*`, `timestamped_at`, `tsa_host`, `icp_note` em `signature_requests`. A variável `SIGNATURE_TSA_ALLOW_LOCAL=1` existe só para testes (permite TSA local).

## Portal do cliente (assinar e receber)

- **Para assinar** (`/portal`): pedidos LEGALOS pendentes de clientes a que o usuário tem acesso ativo ao portal **e** em que ele é signatário (mesmo e-mail, celular ou CPF do usuário/cadastro do cliente). A lista nunca carrega token: o botão "Assinar" chama `openPortalSignatureAction`, que emite um link novo (o enviado por e-mail/WhatsApp deixa de valer), audita `portal.signature_link`, registra `LINK_REISSUED` (`via: portal`) na trilha e leva a `/assinar/[token]`. Nada é reenviado; o código de 6 dígitos continua indo ao canal cadastrado do signatário (a posse do canal segue sendo a prova). Em pedido em ordem, só abre na vez do cliente.
- **Assinados**: pedidos concluídos com PDF selado **compartilhado com o portal** (`Document.sharedWithPortal`) e do cliente; download por `/api/portal/documents/[id]` (`Cache-Control: private, no-store`, auditado) e link para `/verificar/[id]`.
- **Opção no pedido** (`shareWithPortal`, coluna `share_sealed_with_portal`): ao selar, o PDF é compartilhado com o portal e o cliente recebe um único aviso (`sealed_notice_at`) por e-mail, ou WhatsApp se não houver e-mail, com o link do portal (login) e da verificação. Sem anexo: o PDF só sai pelo portal autenticado.

### Selfie guiada (prova de vida e comparação facial)

Na etapa "Confirme sua identidade", depois de escolher a **frente do documento**, o signatário pode fazer a **selfie ao vivo** (estilo gov.br):

1. A câmera frontal abre num oval com orientação em tempo real (`frameGuidance` em `src/lib/signatures/face.ts`): um rosto só, centralizado, do tamanho certo, com luz suficiente, de frente. "Sem boné/óculos escuros" é pedido no texto; o sistema **não** detecta esses itens.
2. **Prova de vida**: dois movimentos sorteados na ordem, **piscar** e **virar o rosto** para um lado (gestos do Human), 25 s por movimento. O motor também mede passivamente "rosto real" (antifalsificação) e "vivo"; média abaixo de 40/100 resulta em `WEAK` em vez de `PASSED`.
3. **Comparação**: o melhor quadro frontal vira a selfie enviada; o descritor do rosto dele é comparado com o do retrato do documento (tenta a imagem inteira e recortes, porque o retrato do RG/CNH é pequeno). A nota vai de 0 a 100: 70+ "parecem a mesma pessoa", 50–69 "incerta", abaixo disso "parecem diferentes", sem nota "não foi possível comparar". **Esses limites são iniciais e precisam ser calibrados com casos reais do escritório** antes de qualquer decisão apoiada neles.
4. O navegador envia a selfie (JPEG) e o campo `face` (JSON: motor, resultado da prova de vida, movimentos feitos, notas passivas e nota de semelhança). O servidor só valida o formato (`parseFaceReport`) e grava em `signature_identity_checks.face_*`; nada é recalculado no servidor.
5. Se a câmera, o WebGL ou os modelos falharem, ou o signatário preferir, o envio de **foto da galeria** continua valendo (`SKIPPED`, "sem câmera guiada"). A tela do advogado mostra a sugestão em qualquer caso, rotulada como indício.

**Onde roda**: biblioteca `@vladmandic/human` 3.3.6 empacotada no app e **modelos em `public/face-models/`** (blazeface, facemesh, iris, faceres, antispoof, liveness; ~13 MB, baixados só quando o signatário abre a câmera). Nenhuma imagem ou descritor vai para serviço externo. A política de câmera (`Permissions-Policy: camera=(self)`) vale só para `/assinar/[token]`; o resto do app segue com `camera=()`.

**Limites que precisam ficar claros**: a comparação facial é **indício, não prova pericial**; não detecta deepfake, máscara nem foto de foto de forma confiável; o resultado vem do aparelho do signatário e um navegador adulterado poderia enviar notas falsas (por isso a decisão continua sendo de quem confere as imagens); a precisão cai com retrato pequeno ou antigo, pouca luz, óculos e diferença de idade. Para risco alto, use validação biométrica com base oficial (gov.br/SERPRO) ou certificado ICP-Brasil.
