import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { lerOab, linkOab, linkProcesso } from "@/lib/busca/links";
import { LIMITES } from "@/lib/busca/types";
import { consultarOab } from "@/server/busca/service";
import { visitante } from "@/server/busca/visitor";
import { date, Empty, Hero } from "../../../../_parts";
import { ChamadaDemonstracao } from "../../../_gate";
import { AbasConsulta, AvisoFalha, AvisoFonte, FormOab, LinkRemocao } from "../../../_parts";
import { exigirBusca } from "../../../_exigir";

// Tela com dados de terceiros: fora dos buscadores.
export const metadata: Metadata = {
  title: "Consulta por OAB",
  robots: { index: false, follow: false },
};

export default async function Page({ params }: { params: Promise<{ uf: string; numero: string }> }) {
  await exigirBusca();
  const { uf, numero } = await params;
  const lida = lerOab(uf, numero);
  if (!lida) redirect("/consulta?erro=oab");
  // Um só endereço por OAB (UF minúscula, sem zeros à esquerda nem pontos).
  const caminho = linkOab(lida.uf, lida.oab);
  if (caminho !== `/consulta/oab/${uf}/${numero}`) redirect(caminho);

  const r = await consultarOab({ uf: lida.uf, numero: lida.oab }, await visitante());
  const processos = r.ok ? [...r.dados.processos].sort((a, b) => (b.ultimaData ?? "").localeCompare(a.ultimaData ?? "")) : [];

  return (
    <>
      <Hero eyebrow="Consulta por OAB" title={`OAB/${lida.uf} ${lida.oab}`}>
        <p className="aud-lead">
          {r.ok && r.dados.advogadoNome ? `${r.dados.advogadoNome}. ` : ""}
          Processos com publicação no Diário de Justiça Eletrônico Nacional nos últimos {LIMITES.diasOab} dias.
        </p>
      </Hero>
      <div className="aud-wrap aud-content">
        <AbasConsulta atual="oab" />

        {!r.ok ? (
          <>
            <AvisoFalha falha={r} />
            {r.codigo !== "REMOVIDO" && (
              <section className="aud-card">
                <h3>Consultar de novo</h3>
                <FormOab uf={lida.uf} numero={lida.oab} />
              </section>
            )}
          </>
        ) : (
          <>
            <div className="aud-card warning">
              <h3>Esta não é a carteira completa do advogado</h3>
              <p>
                Só aparecem os processos que tiveram publicação para esta OAB entre {date(r.dados.desde)} e {date(r.dados.ate)}.
                Processo sem publicação nesse período, em segredo de justiça ou fora do Diário fica de fora.
              </p>
            </div>

            {processos.length === 0 ? (
              <Empty title="Nenhum processo para mostrar neste período">
                Não encontramos publicações para mostrar entre {date(r.dados.desde)} e {date(r.dados.ate)}. Isso não quer dizer que o
                advogado não tenha processos. Confira a UF e o número da OAB.
              </Empty>
            ) : (
              <>
                <h2>
                  {processos.length === 1 ? "1 processo com publicação" : `${processos.length} processos com publicação`}
                  {r.dados.parcial ? " (lista incompleta)" : ""}
                </h2>
                {processos.map((p) => (
                  <article className="aud-card" key={p.digitos || p.numero}>
                    <h3>
                      <Link className="aud-link" href={linkProcesso(p.digitos)} prefetch={false} rel="nofollow">
                        {p.numero}
                      </Link>
                    </h3>
                    <div className="aud-meta">
                      {p.tribunal && <span>{p.tribunal}</span>}
                      {p.orgao && <span>{p.orgao}</span>}
                      {p.classe && <span>{p.classe}</span>}
                    </div>
                    <p className="aud-muted">
                      {p.publicacoes === 1 ? "1 publicação no período" : `${p.publicacoes} publicações no período`}
                      {p.ultimaData ? `. Última em ${date(p.ultimaData)}.` : "."}
                    </p>
                  </article>
                ))}
              </>
            )}

            <AvisoFonte janela={r.dados} />
            <LinkRemocao tipo="oab" alvo={`${lida.uf}${lida.oab}`} />

            <section className="aud-card">
              <h3>Consultar outra OAB</h3>
              <FormOab />
            </section>
          </>
        )}

        <h2>Acompanhe no LegalOS</h2>
        <p className="aud-muted">
          Aqui você vê só um retrato dos últimos {LIMITES.diasOab} dias. No LegalOS, o escritório acompanha publicações, prazos e
          processos no dia a dia.
        </p>
        <ChamadaDemonstracao />
      </div>
    </>
  );
}
