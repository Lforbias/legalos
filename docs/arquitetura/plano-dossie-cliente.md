# Plano: dossiê do cliente (LegalOS, Google Drive e API)

Situação em 26/12/2026: etapas 1 a 5 feitas no computador local, sem commit nem publicação. Testadas só com Drive simulado.

Como ficou a etapa 3: botão "Dossiê" na ficha do cliente (só o dono), envio manual, pasta `LegalOS/Dossiês/NOME/` (separada das pastas de documentos, que podem ter sido compartilhadas).

Etapa 4: `primarios/dossie-mcp.mjs` (ver `primarios/README.md`). Ainda não ligado aos Primários.

Etapa 5: em Integrações, "Dossiês dos clientes > Começar carga" (dono, com verificação em duas etapas). Até 10 clientes por rodada da rotina do Drive; para quando o Google pede. Ligada, também pega clientes novos; não atualiza quem já tem dossiê.

Ainda falta: copiar os arquivos dos documentos para o dossiê (hoje vai a lista com os links), atualizar sozinho, apagar do Drive quando o cliente é excluído.

## Objetivo

Cada cliente ter um pacote completo e organizado de informação, guardado numa pasta própria no Google Drive e disponível por API, para os Primários e outras ferramentas entenderem o caso do cliente.

## Ideia central

```
LegalOS (dado original) -> Dossiê do cliente -> Google Drive -> MCP de leitura do Drive -> Primários
```

- O LegalOS continua sendo o lugar onde o dado nasce e é corrigido.
- O Drive é cópia de mão única: o que for editado nos resumos lá não volta.
- Decidido em 26/12/2026: o segundo MCP extrai os dados do Google Drive. A informação fica tão atual quanto o último envio, e quem lê pelo Drive não passa pelas permissões do LegalOS. Por isso cada arquivo do dossiê leva a data da atualização.

## Segundo MCP (leitura do Drive)

Ponto de partida: `primarios/drive.mjs`, que já busca, lista e lê a pasta CLIENTES só para leitura.

O que falta:
- Ler PDF e imagem, ou o LegalOS gravar junto uma versão em texto.
- Ler os arquivos de dados: hoje JSON não é lido.
- Consultas prontas: situação do cliente, processos, histórico, conversas.
- Um índice na raiz (nome, CPF, pasta) para achar um entre milhares.

## O que já existe

- Pasta por cliente ativo e subpasta por processo (`google-drive.service.ts`).
- Envio automático dos documentos. Processos sigilosos nunca vão. O acesso ao Google é restrito aos arquivos que o LegalOS cria (`drive.file`).
- API `/api/v1` com chaves por escopo (clientes, processos, intimações, prazos) e MCP.

Falta levar: cadastro, histórico, conversas, ligações, e-mails, agenda, reuniões e financeiro.

## Estrutura da pasta

```
NOME DO CLIENTE/
  00 Situação atual        (1 página: problema, onde está, pendências, próxima data)
  01 Cadastro
  02 Documentos do cliente
  03 Conversas             (um arquivo por mês: WhatsApp, ligações, e-mails)
  Processos/
    NÚMERO - TÍTULO/
      Resumo
      Histórico
      Documentos
      Financeiro
  dados/                   (os mesmos dados em formato de máquina, JSON)
```

Conversa de cliente com vários processos segue a regra já decidida: fica no cliente até alguém marcar o processo.

## Nunca sai do LegalOS

- Senhas do cofre.
- Processos sigilosos e as conversas ligadas a eles.

## Etapas

1. **Histórico completo** (ver `plano-historico-unificado.md`). É a matéria-prima do dossiê.
2. **Montar o dossiê** de um cliente e conferir o conteúdo com o escritório.
3. **Drive:** gravar o dossiê na pasta e atualizar só o que mudou.
4. **Segundo MCP:** ler o dossiê a partir do Drive.
5. **Carga dos clientes antigos,** em lotes, respeitando o limite do Google.

A "Situação atual" começa só com fatos (fase, próxima data, pendências abertas). Resumo escrito por IA é uma decisão separada.

## Riscos

- Quem tem acesso à pasta no Drive vê tudo, sem passar pelas permissões do LegalOS. A pasta raiz precisa ser restrita, e pasta compartilhada com cliente não pode receber o dossiê.
- O dossiê reúne dado sensível (saúde, por exemplo). Vale a LGPD: registrar o que saiu e conseguir apagar quando o cliente for excluído.
- Espaço: áudios e anexos de milhares de clientes pesam. Medir antes da carga.

## Decidido em 26/12/2026

Vai para o Drive o dossiê inteiro, incluindo financeiro e notas internas. Ficam de fora apenas as senhas do cofre e os processos sigilosos (com as conversas ligadas a eles). Por isso a pasta raiz precisa ser restrita a quem pode ver essas informações.

## Onde ficam as pastas (decidido em 26/12/2026)

Numa raiz própria do LegalOS, separada da pasta CLIENTES. As pastas antigas ficam como estão.

```
LegalOS/
  índice            (nome, CPF e pasta de cada cliente)
  NOME DO CLIENTE/  (estrutura acima)
```

- O segundo MCP aponta para essa raiz. Os Primários continuam podendo ler a CLIENTES antiga se forem apontados para as duas.
- Cliente que hoje está ligado a uma pasta antiga também ganha pasta na raiz nova, e o dossiê é gravado só nela.
