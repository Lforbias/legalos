import type { Metadata } from "next";
import { digitosCnj, linkProcesso } from "@/lib/busca/links";
import type { ConsultaProcesso, Falha, Publicacao } from "@/lib/busca/types";
import { LIMITES } from "@/lib/busca/types";
import { noticeParagraphs } from "@/lib/notices/format-text";
import { formatCnj } from "@/lib/validation/br-documents";
import { consultarProcesso } from "@/server/busca/service";
import { visitante } from "@/server/busca/visitor";
import { date, Empty, Hero } from "../../../_parts";
import { ChamadaDemonstracao, TeorBloqueado } from "../../_gate";
import { AbasConsulta, AvisoFalha, AvisoFonte, FormProcesso, LinkRemocao } from "../../_parts";
import "./processo.css";
import { exigirBusca } from "../../_exigir";

type Props = { params: Promise<{ numero: string }> };

/** Aceita o número com ou sem pontuação. Endereço malformado vira "inválido", sem chamar a fonte. */
async function lerNumero(params: Props["params"]) {
  const { numero } = await params;
  try {
    return digitosCnj(decodeURIComponent(numero));
  } catch {
    return null;
  }
}

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const digitos = await lerNumero(params);
  return {
    title: digitos ? `Processo ${formatCnj(digitos)}` : "Consulta de processo",
    robots: { index: false, follow: false },
  };
}

export default async function Page({ params }: Props) {
  await exigirBusca();
  const digitos = await lerNumero(params);
  const r = digitos ? await consultarProcesso(digitos, await visitante()) : null;
  return (
    <div className="busca-proc">
      <Hero eyebrow="Consulta de processo" title={digitos ? formatCnj(digitos) : "Número de processo inválido"}>
        <p className="aud-lead">Publicações deste processo no Diário de Justiça Eletrônico Nacional.</p>
      </Hero>
      <div className="aud-wrap aud-content">
        <AbasConsulta atual="processo" />
        {!digitos || !r ? (
          <section className="aud-card">
            <p role="alert" className="aud-feedback error">
              Confira o número: são 20 dígitos, no formato 0000000-00.0000.0.00.0000.
            </p>
            <FormProcesso />
          </section>
        ) : (
          <div className="aud-grid">
            <div>{r.ok ? <Resultado dados={r.dados} /> : <Falhou falha={r} digitos={digitos} />}</div>
            <aside>
              <section className="aud-card">
                <h3>Consultar outro processo</h3>
                <FormProcesso />
              </section>
              <LinkRemocao tipo="processo" alvo={digitos} />
              <ChamadaDemonstracao />
            </aside>
          </div>
        )}
      </div>
    </div>
  );
}

function Resultado({ dados }: { dados: ConsultaProcesso }) {
  const total = dados.publicacoes.length;
  if (!total)
    return (
      <>
        <Empty title="Nenhuma publicação encontrada">
          {dados.parcial
            ? "Não foi possível ler tudo o que a fonte tem, e nada deste processo apareceu na parte lida. "
            : `O Diário não trouxe publicação deste processo nos últimos ${LIMITES.diasProcesso} dias. `}
          Isso não quer dizer que o processo não existe ou está parado.
        </Empty>
        <AvisoFonte janela={dados} />
      </>
    );
  return (
    <>
      <h2 className="busca-proc-titulo">
        {total === 1 ? "1 publicação" : `${total} publicações`}
        {dados.tribunal ? ` · ${dados.tribunal}` : ""}
      </h2>
      <AvisoFonte janela={dados} />
      <ol className="busca-linha" aria-label="Publicações, da mais recente para a mais antiga">
        {dados.publicacoes.map((p) => (
          <Item key={p.id} p={p} />
        ))}
      </ol>
    </>
  );
}

function Item({ p }: { p: Publicacao }) {
  // o link vem de fora: só endereço web
  const link = p.link && /^https?:\/\//i.test(p.link) ? p.link : null;
  return (
    <li>
      <article className="aud-card">
        <p className="busca-linha-data">
          {p.data ? <time dateTime={p.data}>{date(p.data)}</time> : "Data não informada"}
        </p>
        <h3>{p.tipo}</h3>
        <p className="aud-muted">
          {[p.tribunal, p.orgao, p.classe].filter(Boolean).join(" · ") || "Órgão e classe não informados"}
        </p>
        {p.teor ? (
          <details className="busca-teor">
            <summary>Ler o texto completo</summary>
            <div className="aud-prose">
              {noticeParagraphs(p.teor).map((t, i) => (
                <p key={i}>{t}</p>
              ))}
            </div>
          </details>
        ) : p.temTeor ? (
          <TeorBloqueado />
        ) : (
          <p className="aud-muted">Texto não disponível nesta consulta.</p>
        )}
        <p className="aud-muted busca-linha-fonte">
          Fonte: DJEN/CNJ ·{" "}
          {link ? (
            <a className="aud-link" href={link} target="_blank" rel="noopener noreferrer nofollow">
              Abrir no site oficial
            </a>
          ) : (
            "link oficial não informado"
          )}
        </p>
      </article>
    </li>
  );
}

const TITULOS: Record<Falha["codigo"], string> = {
  DESLIGADA: "Consulta desligada",
  ENTRADA_INVALIDA: "Número inválido",
  LIMITE: "Limite de consultas atingido",
  FONTE_PAUSADA: "Consulta ao Diário em pausa",
  FONTE_BLOQUEOU: "Consulta ao Diário em pausa",
  FONTE_INDISPONIVEL: "Não conseguimos consultar o Diário agora",
  REMOVIDO: "Informação não exibida",
};

function Falhou({ falha, digitos }: { falha: Falha; digitos: string }) {
  const final = falha.codigo === "REMOVIDO" || falha.codigo === "DESLIGADA" || falha.codigo === "ENTRADA_INVALIDA";
  const minutos = falha.tentarEmSeg ? Math.ceil(falha.tentarEmSeg / 60) : 0;
  return (
    <section className="aud-card">
      <h3>{TITULOS[falha.codigo]}</h3>
      <AvisoFalha falha={falha} />
      {!final && (
        <>
          {minutos > 0 && !/\d/.test(falha.mensagem) && (
            <p className="aud-muted">Espere cerca de {minutos} min antes de tentar de novo.</p>
          )}
          <div className="aud-actions">
            {/* recarrega a página: nada é pré-carregado, cada tentativa consulta a fonte */}
            <a className="aud-btn" href={linkProcesso(digitos)}>Tentar de novo</a>
            <a className="aud-link" href="https://comunica.pje.jus.br/" target="_blank" rel="noopener noreferrer nofollow">
              Consultar no site oficial do Diário
            </a>
          </div>
        </>
      )}
    </section>
  );
}
