# Assinatura eletrônica própria do LegalOS (v1)

Novo provedor `provider = "LEGALOS"` em `SignatureRequest`, ao lado de `MANUAL` e `ASSINA_AI`. Reaproveita o pedido, o status, o prazo de cobrança (alerta em `/alertas`), a tela `/assinaturas`, Documentos, o e-mail (`sendMailSafe`) e o WhatsApp do escritório (`getTransport`). Nenhum canal novo.

## O que a v1 entrega (e o que não entrega)

Assinatura **eletrônica simples, com elementos de avançada leve**, no sentido do art. 4º, I e II, e do art. 10, § 2º, da MP 2.200-2/2001 e da Lei 14.063/2020: as partes aceitam usar meio não ICP-Brasil e o escritório guarda evidências suficientes para demonstrar autoria e integridade.

Entrega: link único por signatário; leitura do PDF; aceite explícito e nome digitado como manifestação de vontade; código de 6 dígitos enviado ao e-mail ou WhatsApp cadastrado (prova de **posse do canal**, não de identidade civil); registro de data/hora UTC, IP, user-agent, canal, SHA-256 do PDF original e hash do código; trilha de eventos append-only encadeada por hash; PDF selado com página de certificado e SHA-256 do arquivo final, guardado em Documentos; página pública de verificação.

Não entrega: assinatura qualificada (certificado ICP-Brasil, presunção de validade do art. 10, § 1º, da MP 2.200-2); verificação de identidade civil (selfie, documento com foto, biometria); carimbo do tempo de terceiros (a data vem do relógio do servidor); rubrica em posição específica da página; garantia de aceitação em todos os juízos ou órgãos. Para atos que exigem assinatura qualificada (ex.: alguns cartórios, escrituras, certos órgãos) ou quando houver risco real de o signatário negar a autoria, usar a Assina AI ou certificado ICP-Brasil. Para procuração *ad judicia* e contrato de honorários, a assinatura eletrônica simples/avançada é admitida; o ônus de provar autoria, se contestada, é de quem a invoca, e é para isso que existem as evidências acima.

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

Certificado ICP-Brasil (assinatura PAdES do PDF selado), selfie e documento com foto, carimbo do tempo de terceiros (ICP-Brasil/TSA), desenho de rubrica em posição específica da página, lembrete automático agendado (hoje o lembrete é o reenvio manual + alerta de atraso), assinatura de DOCX gerado por modelo (hoje só PDF), 2º fator por WhatsApp separado do canal do link.

## Portal do cliente (assinar e receber)

- **Para assinar** (`/portal`): pedidos LEGALOS pendentes de clientes a que o usuário tem acesso ativo ao portal **e** em que ele é signatário (mesmo e-mail, celular ou CPF do usuário/cadastro do cliente). A lista nunca carrega token: o botão "Assinar" chama `openPortalSignatureAction`, que emite um link novo (o enviado por e-mail/WhatsApp deixa de valer), audita `portal.signature_link`, registra `LINK_REISSUED` (`via: portal`) na trilha e leva a `/assinar/[token]`. Nada é reenviado; o código de 6 dígitos continua indo ao canal cadastrado do signatário (a posse do canal segue sendo a prova). Em pedido em ordem, só abre na vez do cliente.
- **Assinados**: pedidos concluídos com PDF selado **compartilhado com o portal** (`Document.sharedWithPortal`) e do cliente; download por `/api/portal/documents/[id]` (`Cache-Control: private, no-store`, auditado) e link para `/verificar/[id]`.
- **Opção no pedido** (`shareWithPortal`, coluna `share_sealed_with_portal`): ao selar, o PDF é compartilhado com o portal e o cliente recebe um único aviso (`sealed_notice_at`) por e-mail, ou WhatsApp se não houver e-mail, com o link do portal (login) e da verificação. Sem anexo: o PDF só sai pelo portal autenticado.
