import type { Metadata } from "next";
import Link from "next/link";
import { categories } from "@/lib/audience/policy";
import { linkProcesso, linkTema } from "@/lib/busca/links";
import { temaPorSlug, TEMAS, TRIBUNAIS_DECISOES } from "@/lib/busca/temas";
import { LIMITES, type Decisao, type ResultadoDecisao } from "@/lib/busca/types";
import { buscarDecisoes } from "@/server/busca/service";
import { visitante } from "@/server/busca/visitor";
import { date, Empty, Hero } from "../../_parts";
import { ChamadaDemonstracao, TeorBloqueado } from "../_gate";
import { AbasConsulta, AvisoFalha, AvisoFonte, LinkRemocao } from "../_parts";
import { exigirBusca } from "../_exigir";

type Busca = { searchParams: Promise<Record<string, string | string[] | undefined>> };

/** Períodos dentro da janela que o serviço consulta. O recorte é feito aqui, sem nova consulta à fonte. */
const PERIODOS = [7, 30, LIMITES.diasDecisoes] as const;

const RESULTADOS: Record<ResultadoDecisao, string> = {
  procedente: "Procedente",
  parcial: "Parcialmente procedente",
  improcedente: "Improcedente",
  extinto: "Extinto sem julgar o mérito",
  acordo: "Acordo homologado",
};

const um = (v: string | string[] | undefined) => (typeof v === "string" ? v : "");

/** Só a página inicial das decisões entra nos buscadores; com qualquer filtro, não. */
export async function generateMetadata({ searchParams }: Busca): Promise<Metadata> {
  const q = await searchParams;
  const filtrada = Boolean(q.tema || q.tribunal || q.periodo);
  return {
    title: "Decisões recentes por tema",
    description: "Veja publicações recentes de decisões no Diário de Justiça Eletrônico Nacional, por tema e tribunal, com o link oficial.",
    alternates: { canonical: "/consulta/jurisprudencia" },
    ...(filtrada ? { robots: { index: false, follow: false } } : {}),
  };
}

export default async function Jurisprudencia({ searchParams }: Busca) {
  await exigirBusca();
  const q = await searchParams;
  const tema = temaPorSlug(um(q.tema));
  const tribunal = TRIBUNAIS_DECISOES.includes(um(q.tribunal)) ? um(q.tribunal) : "";
  const periodo = PERIODOS.find((p) => String(p) === um(q.periodo)) ?? LIMITES.diasDecisoes;

  return (
    <>
      <Hero eyebrow="LegalOS Busca" title={tema ? `Decisões sobre ${tema.rotulo}` : "Decisões recentes por tema"}>
        <p className="aud-lead">
          Publicações dos últimos {LIMITES.diasDecisoes} dias no Diário de Justiça Eletrônico Nacional, com o link oficial quando a fonte
          informa. É uma amostra para pesquisa: não mostra tudo o que foi decidido e não indica como o seu caso será julgado.
        </p>
      </Hero>
      <div className="aud-wrap aud-content">
        <AbasConsulta atual="jurisprudencia" />

        <section className="aud-card">
          <form className="aud-busca-form" action="/consulta/jurisprudencia" method="get" key={`${tema?.slug}-${tribunal}-${periodo}`}>
            <label>
              Tema
              <select className="aud-input" name="tema" required defaultValue={tema?.slug ?? ""}>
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
            <label>
              Período
              <select className="aud-input" name="periodo" defaultValue={periodo}>
                {PERIODOS.map((p) => <option key={p} value={p}>Últimos {p} dias</option>)}
              </select>
            </label>
            <button className="aud-btn primary">Ver decisões</button>
          </form>
        </section>

        {tema ? (
          <Resultados tema={tema.slug} tribunal={tribunal} periodo={periodo} />
        ) : (
          <>
            {um(q.tema) && <p role="alert" className="aud-feedback error">Esse tema não está na lista. Escolha um dos temas abaixo.</p>}
            <div className="aud-columns">
              {categories.filter((area) => TEMAS.some((t) => t.area === area)).map((area) => (
                <section className="aud-card" key={area}>
                  <h2>{area}</h2>
                  {TEMAS.filter((t) => t.area === area).map((t) => (
                    <Link className="aud-listlink" key={t.slug} href={linkTema(t.slug, tribunal)} prefetch={false}>
                      {t.rotulo} →
                    </Link>
                  ))}
                </section>
              ))}
            </div>
          </>
        )}

        <ChamadaDemonstracao />
      </div>
    </>
  );
}

async function Resultados({ tema, tribunal, periodo }: { tema: string; tribunal: string; periodo: number }) {
  const r = await buscarDecisoes({ tema, tribunal: tribunal || null }, await visitante());
  if (!r.ok) return <AvisoFalha falha={r} />;

  const corte = new Date(Date.parse(r.dados.ate) - periodo * 86_400_000).toISOString().slice(0, 10);
  const recortado = periodo < LIMITES.diasDecisoes;
  const decisoes = recortado ? r.dados.decisoes.filter((d) => d.data && d.data >= corte) : r.dados.decisoes;

  return (
    <>
      <AvisoFonte janela={r.dados} />
      {decisoes.length === 0 ? (
        <Empty title="Nenhuma publicação encontrada com esses filtros">
          Tente outro tribunal ou um período maior. Isso não quer dizer que não existam decisões sobre o tema.
        </Empty>
      ) : (
        <>
          <p role="status">
            {decisoes.length} {decisoes.length === 1 ? "publicação" : "publicações"}
            {tribunal ? ` do ${tribunal}` : ""}
            {recortado ? `, desde ${date(corte)}` : ""}.
          </p>
          <p className="aud-muted">
            A indicação de resultado é uma leitura automática do texto e pode estar errada. Ela não é estatística nem previsão. Confira a
            decisão inteira na fonte oficial, inclusive se houve recurso.
          </p>
          {decisoes.map((d) => <Item key={d.id} d={d} />)}
        </>
      )}
    </>
  );
}

function Item({ d }: { d: Decisao }) {
  return (
    <article className="aud-card">
      {d.resultado && <span className="aud-tag">Leitura automática: {RESULTADOS[d.resultado]}</span>}
      <h3>
        {d.tipo}
        {d.tribunal ? ` · ${d.tribunal}` : ""}
        {d.data ? ` · ${date(d.data)}` : ""}
      </h3>
      <p className="aud-muted">{[d.classe, d.orgao].filter(Boolean).join(" · ")}</p>
      {d.processo && (
        <p>
          Processo{" "}
          {d.processoDigitos ? (
            <Link className="aud-link" href={linkProcesso(d.processoDigitos)} prefetch={false} rel="nofollow">{d.processo}</Link>
          ) : (
            d.processo
          )}
        </p>
      )}
      {d.trecho && <p>{d.trecho}</p>}
      {d.teor !== null ? (
        <details>
          <summary>Ler o texto completo</summary>
          <p style={{ whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}>{d.teor}</p>
        </details>
      ) : (
        d.temTeor && <TeorBloqueado />
      )}
      {d.link && /^https?:\/\//i.test(d.link) && (
        <p>
          <a className="aud-link" href={d.link} target="_blank" rel="noopener noreferrer nofollow">Abrir no site oficial</a>
        </p>
      )}
      <LinkRemocao tipo="publicacao" alvo={d.id} />
    </article>
  );
}
