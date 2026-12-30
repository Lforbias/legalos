# LegalOS Busca: contrato da equipe

Site público e gratuito de consulta jurídica, dentro da área `(audience)`. Objetivo: atrair, gerar cadastro (conta pública) e pedido de demonstração do LegalOS. A consulta não é vendida.

## Proteções (obrigatórias)

1. Só DJEN ao vivo (`src/lib/djen/client.ts`). Nunca DataJud. Nunca coleta em massa.
2. Chamar `fetchDjenPage(..., { retries: 0 })`. Em 403 ou 429: gravar a pausa (`audience_busca_cache`, `key='pausa'`, `payload='{}'`, 15 min), responder `FONTE_BLOQUEOU` e não insistir. Com pausa ativa: `FONTE_PAUSADA`, sem chamar a fonte.
3. Limites (`LIMITES` em `src/lib/busca/types.ts`): por IP (`RateLimiter`, em memória) e um total por minuto para o site inteiro, contado por chamada ao DJEN. O IP de saída é o mesmo do monitoramento dos escritórios. Resposta vinda do cache não conta no total do site.
4. Cache curto em `audience_busca_cache` (15 min; decisões 60 min). Apagar vencidos ao gravar. Falha não é gravada.
5. Supressão é aplicada DEPOIS de ler o cache, em toda resposta. Vale enquanto `status <> 'recusada'`. Processo suprimido some da tela dele, da lista da OAB e das decisões. OAB suprimida: a tela dela responde `REMOVIDO`. Publicação suprimida some de qualquer lista.
6. Sem busca por nome de parte, CPF ou CNPJ. Tema vem de lista fechada (`src/lib/busca/temas.ts`); não existe texto livre.
7. Teor só com conta pública: com `comConta=false` o serviço devolve `teor: null`. A tela não recebe o texto.
8. Texto com "segredo de justiça": sem `teor` e sem `trecho`. Itens cancelados não aparecem.
9. `trecho` (decisões): até 280 caracteres, com `maskSensitive` (CPF, CNPJ, e-mail). Atenção: nomes de partes podem aparecer no trecho.
10. No filtro por processo, descartar todo item cujo `numeroProcesso` seja diferente do pedido. Se vierem itens e nenhum bater, a fonte ignorou o filtro: `FONTE_INDISPONIVEL` (nunca mostrar os itens).
11. Nunca ler tabelas do SaaS. Só `audience_*` (e `com_prospects` pelo funil que já existe em `demo()`).
12. Nada fictício apresentado como real. Exemplos em tela precisam dizer que são exemplos, e é melhor não ter.
13. Área desligada por padrão: `audience_settings.busca_enabled` E `legal_approved`. Desligada: `notFound()` em cada página (menos /consulta/remocao), sem item no menu e no sitemap, e o serviço devolve `DESLIGADA` (exceto `pedirRemocao`).
14. `robots: { index: false, follow: false }` em processo, OAB, remoção e em decisões com tema escolhido.
15. `<Link prefetch={false}>` para processo, OAB e decisões (cada abertura consulta a fonte).
16. Não gravar o que foi consultado junto com quem consultou. Evento de funil: `event("busca", "busca")`, só a contagem.

## Serviço (`src/server/busca/service.ts`)

```ts
type OpcoesConsulta = { http?: DjenHttp; agora?: Date };

estadoBusca(): Promise<EstadoBusca>                 // pronto
buscaAtiva(): Promise<boolean>                      // pronto
definirInterruptor(ligada: boolean): Promise<void>  // pronto (ligar exige termos aprovados)

consultarProcesso(numero: string, visitante: Visitante, opts?: OpcoesConsulta): Promise<Resultado<ConsultaProcesso>>
consultarOab(entrada: { uf: string; numero: string }, visitante: Visitante, opts?): Promise<Resultado<ConsultaOab>>
buscarDecisoes(entrada: { tema: string /* slug */; tribunal?: string | null }, visitante: Visitante, opts?): Promise<Resultado<ConsultaDecisoes>>
pedirRemocao(pedido: PedidoRemocao, visitante: Visitante): Promise<Resultado<{ protocolo: string; oculto: boolean }>>
listarRemocoes(status?: StatusRemocao): Promise<Remocao[]>
decidirRemocao(id: string, status: "mantida" | "recusada", adminId: string): Promise<void>
```

`Resultado<T> = { ok: true; dados: T } | { ok: false; codigo; mensagem; tentarEmSeg? }`. As funções de consulta não lançam erro para falha esperada; `mensagem` já vem pronta para a tela, em português simples. Lista vazia é `ok: true`.

Códigos: `DESLIGADA`, `ENTRADA_INVALIDA`, `LIMITE`, `FONTE_PAUSADA`, `FONTE_BLOQUEOU`, `FONTE_INDISPONIVEL`, `REMOVIDO`.

Tipos completos em `src/lib/busca/types.ts`.

Nas páginas:

```ts
import { visitante } from "@/server/busca/visitor";
const r = await consultarProcesso(numero, await visitante());
if (!r.ok) return <AvisoFalha falha={r} />;
```

No Next desta versão, `params` e `searchParams` são `Promise` (usar `await`).

## Peças compartilhadas

- `src/lib/busca/links.ts`: `digitosCnj`, `lerOab`, `linkProcesso`, `linkOab`, `linkTema`, `linkRemocao`, `LINK_CADASTRO`.
- `src/app/(audience)/consulta/_parts.tsx`: `FormProcesso`, `FormOab`, `FormTema`, `AbasConsulta`, `AvisoFonte`, `AvisoFalha`, `LinkRemocao`. Também valem `Hero`, `Empty`, `date` de `(audience)/_parts.tsx` e as classes `aud-*`.
- `src/app/(audience)/consulta/_gate.tsx`: `TeorBloqueado`, `ChamadaDemonstracao` (versão simples; agente 8 melhora sem mudar os nomes).
- `/consulta/ir` (pronta): destino dos formulários. Em entrada inválida volta para `/consulta?erro=processo|oab|tema|entrada`.

## Rotas

| Rota | Conteúdo |
| --- | --- |
| `/consulta` | três formulários, aviso de erro de `?erro=`, explicação curta, chamada |
| `/consulta/como-funciona` | fonte, períodos, limites, privacidade, remoção |
| `/consulta/processo/[numero]` | 20 dígitos (aceita formatado) |
| `/consulta/oab/[uf]/[numero]` | processos com publicação nos últimos 30 dias |
| `/consulta/jurisprudencia?tema=&tribunal=` | sem tema: lista de temas; com tema: decisões |
| `/consulta/remocao?tipo=&alvo=` | formulário (server action local) |

## Já feito na fundação

Migration `20270626000000_busca_publica` (coluna `busca_enabled`, `audience_busca_cache`, `audience_busca_removals`, origem `busca`, evento `busca`); `/consulta` público no `src/proxy.ts`; origem `busca` no cadastro (volta para `/consulta`) e no resumo de aquisição; item "Consulta" no menu; `robots.ts` e `sitemap.ts`; `numeroProcesso` no cliente do DJEN.

O parâmetro `numeroProcesso` não foi testado contra o DJEN real (por isso a regra 10).

## Posse dos arquivos (cada um mexe só no seu)

| Agente | Arquivos |
| --- | --- |
| 3 | `src/server/busca/**`, `src/lib/busca/**`, `src/tests/unit/busca*.test.ts`, `src/tests/integration/busca*.test.ts` |
| 4 | `consulta/page.tsx`, `consulta/como-funciona/**`, `consulta/consulta.css` |
| 5 | `consulta/processo/**` |
| 6 | `consulta/oab/**` |
| 7 | `consulta/jurisprudencia/**` |
| 8 | `consulta/remocao/**`, `consulta/_gate.tsx`, `src/app/admin/conteudo/**`, `(audience)/acesso/page.tsx` (texto para `origem=busca`), pedido de demonstração/funil (`src/server/audience/**`, `src/app/api/audience/**`) |

`consulta/` = `src/app/(audience)/consulta/`. Fundação (`_parts.tsx`, `layout.tsx`, `ir/`, migration, proxy, robots, sitemap): pedir ao coordenador antes de mudar.

## Para o dono decidir (a fundação já segue a opção mais cautelosa)

- Remoção oculta na hora, antes de alguém analisar. Risco: alguém pedir para ocultar o que não é dele; o admin pode recusar.
- Decisões só por temas de lista fechada (15 temas), sem texto livre.
- A consulta só liga com os termos e a política de privacidade aprovados; vale revisar os dois para citar a consulta.
