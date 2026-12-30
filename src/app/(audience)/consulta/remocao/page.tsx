import type { Metadata } from "next";
import { Hero } from "../../_parts";
import { AbasConsulta } from "../_parts";
import "../gate.css";
import { buscaAtiva } from "@/server/busca/service";
import { FormRemocao } from "./form";

export const metadata: Metadata = { title: "Pedir remoção", robots: { index: false, follow: false } };

export default async function Remocao({ searchParams }: { searchParams: Promise<{ tipo?: string | string[]; alvo?: string | string[] }> }) {
  const q = await searchParams;
  const tipo = typeof q.tipo === "string" && ["processo", "oab", "publicacao"].includes(q.tipo) ? q.tipo : "";
  const alvo = typeof q.alvo === "string" ? q.alvo.slice(0, 60) : "";
  const ligada = await buscaAtiva();
  return (
    <>
      <Hero eyebrow="LegalOS Busca" title="Pedir remoção">
        <p className="aud-lead">Peça para uma informação deixar de aparecer nesta consulta. Não precisa de conta.</p>
      </Hero>
      <div className="aud-wrap aud-content">
        {ligada && <AbasConsulta atual="remocao" />}
        <section className="aud-card">
          <FormRemocao tipo={tipo} alvo={alvo} />
        </section>
        <p className="aud-muted">A remoção vale só para este site. A publicação oficial continua no Diário de Justiça e no tribunal.</p>
      </div>
    </>
  );
}
