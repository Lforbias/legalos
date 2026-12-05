/** Páginas sintéticas no formato da consulta pública do e-SAJ (cpopg). Nenhum dado real de parte. */

export function esajShowPage(o: { number: string; codigo: string; className?: string; unit?: string; forum?: string; status?: string }) {
  return `<html><head><title>Portal de Serviços e-SAJ</title><script>
  window.saj.env.queryString = 'processo.codigo=${o.codigo}&processo.foro=9&processo.numero=${o.number}';
  $.saj.movimentacoes = { codigoProcesso: '${o.codigo}', idRecursoQueProvocouLiberacaoPorSenha: '' };
  </script></head><body>
  <span id="numeroProcesso" class="unj-larger-1">
      ${o.number}
  </span>
  <span id="labelSituacaoProcesso" class="unj-tag">${o.status ?? "Em andamento"}</span>
  <span id="classeProcesso" title="x">${o.className ?? "Procedimento Comum C&iacute;vel"}</span>
  <span id="assuntoProcesso" title="x">Indeniza&ccedil;&atilde;o por Dano Moral</span>
  <span id="foroProcesso" title="x">${o.forum ?? "Foro Regional IX - Vila Prudente"}</span>
  <span id="varaProcesso" title="x">${o.unit ?? "3&ordf; Vara C&iacute;vel"}</span>
  <span id="juizProcesso" title="x">Juiz Exemplo</span>
  <div id="valorAcaoProcesso">R$         10.000,00</div>
  <div id="dataHoraDistribuicaoProcesso">15/08/2019 às 17:18 - Livre</div>
  </body></html>`;
}

export function esajSecretPage(o: { number: string; codigo: string }) {
  return `<html><script>
  window.saj.env.queryString = 'processo.codigo=${o.codigo}&processo.foro=100&processo.numero=${o.number}';
  $.saj.movimentacoes = { codigoProcesso: '', idRecursoQueProvocouLiberacaoPorSenha: '' };
  </script><div>Se for uma parte ou interessado, digite a senha do processo</div>
  <input type="password" name="senhaProcesso" id="senhaProcesso"></html>`;
}

export const esajNotFoundPage = `<html><script>$.saj.movimentacoes = { codigoProcesso: '' };</script><div id="mensagemRetorno"><li>N&atilde;o existem informa&ccedil;&otilde;es dispon&iacute;veis para os par&acirc;metros informados.</li></div></html>`;

export type SampleMov = { date: string; title: string; complement?: string; movId?: number };

function row(m: SampleMov, i: number) {
  const link = m.movId
    ? `<a class="linkMovVincProc" id="linkMovVincProc-2-${m.movId}" title="Visualizar documento em inteiro teor" href="#liberarAutoPorSenha"
        onclick="javascript:jQuery.saj.validarAberturaIntimacaoNaoRecebida(event, this, 'COD', 96, '#liberarAutoPorSenha')">
        ${m.title}
      </a>`
    : m.title;
  return `
  <tr class="${i % 2 ? "fundoEscuro" : "fundoClaro"} containerMovimentacao" style="">
    <td class="dataMovimentacao" width="120" style="vertical-align: top">
      ${m.date}
    </td>
    <td width="20" valign="top" aria-hidden="true"></td>
    <td class="descricaoMovimentacao" style="vertical-align: top; padding-bottom: 5px">
      ${link}
      <br />
      <span style="font-style: italic;">
        ${m.complement ?? ""}
      </span>
    </td>
  </tr>`;
}

/** Página de movimentações. A primeira traz o cursor num input; as seguintes, numa linha tr#trCursorMovimentacoes. */
export function esajMovPage(movs: SampleMov[], o: { first: boolean; nextCursor: string | null }) {
  const rows = movs.map(row).join("\n");
  if (o.first) return `<table><tbody id="tabelaTodasMovimentacoes">${rows}</tbody></table><input type="hidden" id="cursorMovimentacoesPaginado" value="${o.nextCursor ?? ""}" />`;
  return `${rows}${o.nextCursor ? `<tr id="trCursorMovimentacoes" data-cursor="${o.nextCursor}"><td></td></tr>` : ""}`;
}

/**
 * Transporte falso do e-SAJ: serve o histórico `movs` (mais nova primeiro) em páginas de 5,
 * contando as chamadas e guardando as URLs para conferir que nada além de busca e movimentações é pedido.
 */
export function fakeEsaj(processes: Record<string, { codigo: string; movs: SampleMov[]; secret?: boolean }>, opts: { status?: number } = {}) {
  const calls: string[] = [];
  const http = async (url: string) => {
    calls.push(url);
    if (opts.status) return { url, status: opts.status, body: "" };
    const u = new URL(url);
    if (u.pathname.endsWith("/search.do")) {
      const full = u.searchParams.getAll("dadosConsulta.valorConsultaNuUnificado")[0]!;
      const p = processes[full];
      if (!p) return { url, status: 200, body: esajNotFoundPage };
      return { url: `https://esaj.tjsp.jus.br/cpopg/show.do?processo.codigo=${p.codigo}`, status: 200, body: p.secret ? esajSecretPage({ number: full, codigo: p.codigo }) : esajShowPage({ number: full, codigo: p.codigo }) };
    }
    if (u.pathname.endsWith("/carregarMovimentacoesAjax.do")) {
      const p = Object.values(processes).find((x) => x.codigo === u.searchParams.get("processo.codigo"))!;
      const start = Number(u.searchParams.get("cursor")?.replace("c", "") ?? 0);
      const slice = p.movs.slice(start, start + 5);
      const next = start + 5 < p.movs.length ? `c${start + 5}` : null;
      return { url, status: 200, body: esajMovPage(slice, { first: start === 0, nextCursor: next }) };
    }
    return { url, status: 404, body: "" };
  };
  return { http, calls };
}
