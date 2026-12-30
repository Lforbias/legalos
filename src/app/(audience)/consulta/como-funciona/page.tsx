import type { Metadata } from "next";
import Link from "next/link";
import { LIMITES } from "@/lib/busca/types";
import { TEMAS } from "@/lib/busca/temas";
import { Hero } from "../../_parts";
import { ChamadaDemonstracao } from "../_gate";
import { AbasConsulta } from "../_parts";
import { exigirBusca } from "../_exigir";

const titulo = "Como funciona a consulta";
const descricao =
  "De onde vêm os dados do LegalOS Busca, que período cada consulta cobre, o que fica de fora, como tratamos a privacidade e como pedir a remoção de uma informação.";

export const metadata: Metadata = {
  title: titulo,
  description: descricao,
  alternates: { canonical: "/consulta/como-funciona" },
  openGraph: { title: `${titulo} · LegalOS Busca`, description: descricao, url: "/consulta/como-funciona", siteName: "LegalOS", locale: "pt_BR", type: "article" },
};

export default async function Page() {
  await exigirBusca();
  return (
    <>
      <Hero eyebrow="LegalOS Busca" title={titulo}>
        <p className="aud-lead">De onde vêm os dados, até onde a busca alcança e o que ela não faz.</p>
      </Hero>
      <div className="aud-wrap aud-content">
        <AbasConsulta atual="como-funciona" />

        <section className="aud-card">
          <h2>De onde vêm os dados</h2>
          <p>
            Só do Diário de Justiça Eletrônico Nacional (DJEN), mantido pelo CNJ. A consulta é feita na hora em que você pede. Não montamos um arquivo
            próprio de processos.
          </p>
          <p>
            Para não sobrecarregar a fonte, uma resposta pode ser reaproveitada por até {LIMITES.cacheMin} minutos (nas decisões, até{" "}
            {LIMITES.cacheDecisoesMin} minutos). Toda tela de resultado informa quando os dados foram consultados.
          </p>
        </section>

        <section className="aud-card">
          <h2>Que período cada consulta cobre</h2>
          <div className="aud-scroll">
            <table>
              <thead>
                <tr>
                  <th scope="col">Consulta</th>
                  <th scope="col">O que você informa</th>
                  <th scope="col">Período</th>
                </tr>
              </thead>
              <tbody>
                <tr>
                  <td>Processo</td>
                  <td>Número no padrão do CNJ (20 dígitos)</td>
                  <td>Últimos {LIMITES.diasProcesso} dias</td>
                </tr>
                <tr>
                  <td>OAB</td>
                  <td>UF e número da inscrição</td>
                  <td>Últimos {LIMITES.diasOab} dias</td>
                </tr>
                <tr>
                  <td>Decisões</td>
                  <td>Um dos {TEMAS.length} temas da lista e, se quiser, o tribunal</td>
                  <td>Últimos {LIMITES.diasDecisoes} dias</td>
                </tr>
              </tbody>
            </table>
          </div>
        </section>

        <section className="aud-card">
          <h2>O que fica de fora</h2>
          <ul>
            <li>Atos que não foram publicados no DJEN. A busca não é o andamento completo do processo.</li>
            <li>Processos em segredo de justiça. Se o texto indicar segredo, ele não é exibido.</li>
            <li>Publicações canceladas.</li>
            <li>Parte dos resultados, quando há muitos. Nesse caso a tela avisa que a lista pode estar incompleta.</li>
          </ul>
          <p>
            Nas decisões, a classificação e o trecho são feitos de forma automática e podem errar. Leia a publicação oficial antes de usar.
          </p>
        </section>

        <section className="aud-card">
          <h2>Limites de uso</h2>
          <p>
            Cada visitante pode fazer até {LIMITES.porIpPorHora} consultas por hora, e o site tem um limite total por minuto. Se a fonte bloquear ou
            recusar pedidos, paramos de consultar por alguns minutos e avisamos. Não tentamos contornar o bloqueio.
          </p>
        </section>

        <section className="aud-card">
          <h2>Privacidade</h2>
          <ul>
            <li>Não existe busca por nome de parte, CPF ou CNPJ.</li>
            <li>O texto completo só aparece para quem tem conta gratuita.</li>
            <li>
              Nas decisões, um trecho curto aparece sem conta e pode citar nomes de partes. CPF, CNPJ e e-mail são ocultados nesse trecho.
            </li>
            <li>
              Não guardamos um histórico que ligue o que foi consultado à sua pessoa ou conta. Como em qualquer site, o servidor mantém registros
              técnicos de acesso.
            </li>
            <li>A busca não usa informações dos escritórios que são clientes do LegalOS.</li>
            <li>Pedimos aos buscadores da internet que não indexem as páginas de processo e de advogado.</li>
          </ul>
          <p>
            Veja também a <Link className="aud-link" href="/transparencia/privacidade">política de privacidade</Link> e os{" "}
            <Link className="aud-link" href="/transparencia/termos">termos de uso</Link>.
          </p>
        </section>

        <section className="aud-card">
          <h2>Como pedir a remoção</h2>
          <p>
            Você pode pedir que um processo, uma OAB ou uma publicação deixe de aparecer aqui. O item é ocultado assim que o pedido é registrado e
            depois o pedido é analisado. Isso vale só para este site: a publicação continua no Diário oficial.
          </p>
          <Link className="aud-btn" href="/consulta/remocao">
            Pedir remoção
          </Link>
        </section>

        <p className="aud-muted">
          O LegalOS Busca é um serviço privado e gratuito. Não é um site de tribunal nem do CNJ, não substitui a consulta oficial e não é orientação
          jurídica.
        </p>

        <ChamadaDemonstracao />
      </div>
    </>
  );
}
