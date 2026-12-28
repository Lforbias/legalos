# Mapa dos Tribunais do Brasil

Site independente, sem conexão com outros produtos. Mostra um mapa esquemático das 27 UFs, catálogo pesquisável de tribunais, filtros, fichas individuais e fontes oficiais.

## Iniciar

Requer Node.js 20 ou superior. Não precisa instalar dependências.

```sh
npm run dev
```

Abra [http://localhost:4173](http://localhost:4173). Para mudar a porta, defina `PORT` antes de iniciar.

## Dados e fontes

- Relação e portais dos tribunais: [Catálogo do Poder Judiciário — CNJ](https://www.cnj.jus.br/poder-judiciario/tribunais/).
- Limites estaduais: malha baseada em dados públicos do [IBGE — Malhas Territoriais](https://www.ibge.gov.br/geociencias/organizacao-do-territorio/malhas-territoriais/15774-malhas), em GeoJSON preparado pelo projeto [br-geojson](https://github.com/henriquemalvar/br-geojson) (licença CC0). O arquivo está incluído localmente para o mapa funcionar sem buscar geometria externa.
- Sistemas processuais: [Diagnóstico do CNJ sobre a Resolução 324/2020, seção 4.7](https://bibliotecadigital.cnj.jus.br/jspui/bitstream/123456789/1092/1/Diagnostico_da_Resolucao_CNJ_324_2020_V4_2026_01_28.pdf), publicado em 28/01/2026.
- Cada ficha liga ao portal oficial do tribunal e ao relatório do CNJ. Os dados de sistema são nominais somente quando o relatório identifica o tribunal. Os totais agregados por ramo não são atribuídos artificialmente a órgãos individuais.
- O levantamento não discrimina todos os sistemas por grau ou classe. Essas lacunas aparecem como não individualizadas e precisam ser conferidas na fonte atual do tribunal.

O catálogo cobre os 91 tribunais jurisdicionais do mapa do CNJ, além do STF. Conselhos administrativos não são listados como tribunais jurisdicionais.
