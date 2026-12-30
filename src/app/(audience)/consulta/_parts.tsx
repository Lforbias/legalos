import Link from "next/link";
import { UFS } from "@/lib/mni/tribunals";
import { TEMAS, TRIBUNAIS_DECISOES } from "@/lib/busca/temas";
import { linkRemocao } from "@/lib/busca/links";
import type { Falha, Janela, TipoRemocao } from "@/lib/busca/types";
import { date } from "../_parts";

/** Componentes compartilhados da consulta. Todos os formulários passam por /consulta/ir, que valida e redireciona. */

export function FormProcesso({ inicial = "" }: { inicial?: string }) {
  return (
    <form className="aud-busca-form" action="/consulta/ir" method="get">
      <input type="hidden" name="t" value="processo" />
      <label>
        Número do processo
        <input className="aud-input" name="numero" required maxLength={30} inputMode="numeric" placeholder="0000000-00.0000.0.00.0000" defaultValue={inicial} />
      </label>
      <button className="aud-btn primary">Consultar processo</button>
    </form>
  );
}

export function FormOab({ uf = "", numero = "" }: { uf?: string; numero?: string }) {
  return (
    <form className="aud-busca-form" action="/consulta/ir" method="get">
      <input type="hidden" name="t" value="oab" />
      <label>
        UF da OAB
        <select className="aud-input" name="uf" required defaultValue={uf}>
          <option value="">Escolha</option>
          {UFS.map((u) => <option key={u}>{u}</option>)}
        </select>
      </label>
      <label>
        Número da OAB
        <input className="aud-input" name="numero" required maxLength={12} inputMode="numeric" defaultValue={numero} />
      </label>
      <button className="aud-btn primary">Consultar OAB</button>
    </form>
  );
}

export function FormTema({ tema = "", tribunal = "" }: { tema?: string; tribunal?: string }) {
  return (
    <form className="aud-busca-form" action="/consulta/ir" method="get">
      <input type="hidden" name="t" value="tema" />
      <label>
        Tema
        <select className="aud-input" name="tema" required defaultValue={tema}>
          <option value="">Escolha um tema</option>
          {TEMAS.map((t) => <option key={t.slug} value={t.slug}>{t.area}: {t.rotulo}</option>)}
        </select>
      </label>
      <label>
        Tribunal
        <select className="aud-input" name="tribunal" defaultValue={tribunal}>
          <option value="">Todos</option>
          {TRIBUNAIS_DECISOES.map((t) => <option key={t}>{t}</option>)}
        </select>
      </label>
      <button className="aud-btn primary">Ver decisões</button>
    </form>
  );
}

export function AbasConsulta({ atual }: { atual: "inicio" | "jurisprudencia" | "como-funciona" | "remocao" | "processo" | "oab" }) {
  const abas = [
    ["inicio", "/consulta", "Consultar"],
    ["jurisprudencia", "/consulta/jurisprudencia", "Decisões por tema"],
    ["como-funciona", "/consulta/como-funciona", "Como funciona"],
    ["remocao", "/consulta/remocao", "Pedir remoção"],
  ] as const;
  return (
    <nav className="aud-tabs" aria-label="Consulta">
      {abas.map(([id, href, rotulo]) => (
        <Link key={id} href={href} aria-current={id === atual ? "page" : undefined}>{rotulo}</Link>
      ))}
    </nav>
  );
}

/** Obrigatório em toda tela de resultado: origem, período e limites. */
export function AvisoFonte({ janela }: { janela: Janela }) {
  return (
    <p className="aud-muted">
      Fonte: Diário de Justiça Eletrônico Nacional (DJEN/CNJ). Publicações de {date(janela.desde)} a {date(janela.ate)}, consultadas em{" "}
      {new Date(janela.consultadoEm).toLocaleString("pt-BR", { timeZone: "America/Sao_Paulo" })}.{janela.parcial ? " A lista pode estar incompleta." : ""}{" "}
      Não mostra todo o andamento: processos em segredo de justiça e atos não publicados ficam de fora. Confira sempre no tribunal.
    </p>
  );
}

export function AvisoFalha({ falha }: { falha: Falha }) {
  return (
    <p role="alert" className="aud-feedback error">{falha.mensagem}</p>
  );
}

export function LinkRemocao({ tipo, alvo }: { tipo: TipoRemocao; alvo: string }) {
  return (
    <p className="aud-muted">
      <Link className="aud-link" href={linkRemocao(tipo, alvo)} rel="nofollow">Pedir a remoção desta informação</Link>
    </p>
  );
}
