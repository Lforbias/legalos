# MCP completo

O conector `/api/mcp` ganhou quatro ferramentas que alcançam o que o site faz:

| Ferramenta | Para quê | Acesso |
|---|---|---|
| `legalos_buscar_funcoes` | procurar no catálogo, em português | `mcp:execute` |
| `legalos_ver_funcao` | ver os argumentos de uma função | `mcp:execute` |
| `legalos_consultar` | consultar, baixar e exportar | `mcp:execute` e `mcp:read` |
| `legalos_executar` | criar, editar, excluir, enviar | `mcp:execute` |

Catálogo atual: 975 funções (649 ações, 281 consultas, 45 rotas de arquivo), geradas do próprio código.

## Como conectar

No Claude: Configurações › Conectores › remover e adicionar de novo o LegalOS, marcando o acesso
"Criar e alterar registros diretamente". Exige verificação em duas etapas. Só vale para conexão OAuth
(chave de API não vê o catálogo completo). Sem marcar a caixa, a conexão continua como antes.

## Regras

- A função roda como a pessoa conectada: mesmas permissões, sigilo, validações e auditoria da tela.
- Apagar, enviar, pagar, encerrar e mexer em equipe exigem `confirmar=true`.
- Toda alteração leva chave de idempotência: reenvio não grava duas vezes.
- Consultas sem checagem própria de permissão ficam só para sócio e administrador.
- Os dados saem como na tela (sem mascarar CPF e e-mail), porque editar exige reenviar o registro. Senhas, tokens e chaves saem ocultos.
- Arquivos até 4 MB, em base64.

## Fora de propósito

Login, senha e verificação em duas etapas; cofre de senhas e credenciais de tribunal; envio de certificado;
chaves de API e webhooks; administração da plataforma; aprovação de propostas e ajustes da própria IA;
assinatura em nome de signatário; portal do cliente e conexão com o Google. A lista item a item está em
`SKIPPED`, no fim de `src/server/mcp-completo/catalogo.gerado.ts`.

## Manutenção

Depois de criar ou mudar uma função do site: `npm run mcp:catalogo`. O teste `mcp-completo` falha se o
catálogo estiver desatualizado.

## Limite conhecido

Testado: catálogo inteiro carrega e descreve argumentos; fluxos de tarefa, exportação e permissões.
As 975 funções não foram executadas uma a uma.
