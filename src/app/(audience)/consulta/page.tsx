import type { Metadata } from "next";
import Link from "next/link";
import { Brand } from "@/components/layout/brand";
import { linkTema, LINK_CADASTRO } from "@/lib/busca/links";
import { TEMAS } from "@/lib/busca/temas";
import { LIMITES } from "@/lib/busca/types";
import { AbasConsulta, FormOab, FormProcesso, FormTema } from "./_parts";
import { exigirBusca } from "./_exigir";

const titulo = "Consulta jurídica gratuita: processo, OAB e decisões";
const descricao =
  "Consulte de graça publicações do Diário de Justiça Eletrônico Nacional por número de processo, por OAB ou decisões recentes por tema. Um serviço do LegalOS.";

export const metadata: Metadata = {
  title: { absolute: `${titulo} · LegalOS Busca` },
  description: descricao,
  alternates: { canonical: "/consulta" },
  openGraph: { title: `${titulo} · LegalOS Busca`, description: descricao, url: "/consulta", siteName: "LegalOS", locale: "pt_BR", type: "website" },
  twitter: { card: "summary", title: `${titulo} · LegalOS Busca`, description: descricao },
};

const erros: Record<string, string> = {
  processo: "Número de processo inválido. Digite os 20 dígitos, no formato 0000000-00.0000.0.00.0000, e confira se não há erro de digitação.",
  oab: "OAB inválida. Escolha a UF e digite só o número da inscrição.",
  tema: "Escolha um tema da lista.",
  entrada: "Não entendi o pedido. Escolha um tipo de consulta abaixo.",
};

const abas = [
  ["processo", "Processo"],
  ["oab", "OAB"],
  ["tema", "Decisões"],
] as const;

export default async function Page({ searchParams }: { searchParams: Promise<{ erro?: string | string[] }> }) {
  await exigirBusca();
  const { erro } = await searchParams;
  const codigo = typeof erro === "string" && Object.hasOwn(erros, erro) ? erro : null;
  const aberta = codigo && codigo !== "entrada" ? codigo : "processo";

  return (
    <>
      <section className="aud-hero busca-capa">
        <div className="aud-wrap">
          <div className="busca-marca force-dark">
            <Brand />
            <span>Busca</span>
          </div>
          <h1>O que saiu no Diário sobre um processo, uma OAB ou um tema.</h1>
          <p className="aud-lead">
            Consulta gratuita às publicações do Diário de Justiça Eletrônico Nacional (DJEN), do CNJ. Sem pagar nada e sem precisar de conta para começar.
          </p>

          <div className="busca-caixa">
            {codigo && (
              <p role="alert" className="aud-feedback error">
                {erros[codigo]}
              </p>
            )}
            <fieldset className="busca-abas">
              <legend>Tipo de consulta</legend>
              {abas.map(([id, rotulo]) => (
                <span key={id} className="busca-aba">
                  <input type="radio" name="busca-aba" id={`aba-${id}`} defaultChecked={id === aberta} />
                  <label htmlFor={`aba-${id}`}>{rotulo}</label>
                </span>
              ))}
            </fieldset>
            <div className="busca-painel" data-painel="processo">
              <FormProcesso />
              <p className="aud-muted">Mostra as publicações do processo nos últimos {LIMITES.diasProcesso} dias.</p>
            </div>
            <div className="busca-painel" data-painel="oab">
              <FormOab />
              <p className="aud-muted">Lista os processos com publicação para essa OAB nos últimos {LIMITES.diasOab} dias.</p>
            </div>
            <div className="busca-painel" data-painel="tema">
              <FormTema />
              <p className="aud-muted">Decisões dos últimos {LIMITES.diasDecisoes} dias, em uma lista fechada de temas.</p>
            </div>
          </div>
          <p className="busca-nota">
            Não buscamos por nome de pessoa, CPF ou CNPJ. Este não é um site de tribunal nem do CNJ.{" "}
            <Link href="/consulta/como-funciona">Entenda o que a busca cobre</Link>.
          </p>
        </div>
      </section>

      <div className="aud-wrap aud-content">
        <AbasConsulta atual="inicio" />

        <h2>O que a busca mostra, e o que não mostra</h2>
        <div className="aud-columns">
          <section className="aud-card">
            <h3>Mostra</h3>
            <ul>
              <li>Publicações que saíram no DJEN dentro do período de cada consulta.</li>
              <li>Data, tribunal, órgão e link oficial, quando a fonte informa.</li>
              <li>O texto completo, para quem tem conta gratuita.</li>
            </ul>
          </section>
          <section className="aud-card">
            <h3>Não mostra</h3>
            <ul>
              <li>Todo o andamento do processo.</li>
              <li>Processos em segredo de justiça nem atos que não foram publicados.</li>
              <li>Publicações antigas, anteriores ao período da consulta.</li>
            </ul>
          </section>
        </div>
        <p className="aud-muted">
          Não encontrar nada não quer dizer que não exista. Antes de decidir qualquer coisa, confira no tribunal e fale com um advogado.
        </p>

        <h2>Decisões recentes por tema</h2>
        <nav className="aud-chips" aria-label="Temas">
          {TEMAS.map((t) => (
            <Link key={t.slug} className="aud-chip" href={linkTema(t.slug)} prefetch={false} rel="nofollow">
              {t.rotulo}
            </Link>
          ))}
        </nav>

        <section className="aud-card blue">
          <div className="aud-row">
            <div>
              <h3>Leia o texto completo com uma conta gratuita</h3>
              <p className="aud-muted">A consulta é livre. A conta libera o teor das publicações.</p>
            </div>
            <Link className="aud-btn primary" href={LINK_CADASTRO}>
              Criar conta gratuita
            </Link>
          </div>
        </section>

        <section className="aud-card dark busca-escritorios" aria-labelledby="para-escritorios">
          <span className="aud-tag">Para advogados e escritórios</span>
          <h2 id="para-escritorios">Você consulta um de cada vez. No LegalOS, o escritório acompanha os seus.</h2>
          <p className="aud-muted">
            A busca é a porta de entrada. O LegalOS é o sistema do escritório: clientes, processos, publicações e prazos, tarefas, agenda, financeiro e
            atendimento por WhatsApp no mesmo lugar.
          </p>
          <div className="aud-actions">
            <Link className="aud-btn primary" href="/produto/contato">
              Pedir demonstração
            </Link>
            <Link className="aud-btn" href="/produto/recursos">
              Conhecer o LegalOS
            </Link>
          </div>
        </section>
      </div>
    </>
  );
}
