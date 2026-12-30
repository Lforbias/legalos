import type { Metadata } from "next";
import { viewer } from "@/server/audience/auth";
import { CONSENTIMENTO_DEMO } from "@/server/audience/consulta-demo";
import { Hero } from "../../_parts";
import { AbasConsulta } from "../_parts";
import "../gate.css";
import { FormDemo } from "./form";
import { exigirBusca } from "../_exigir";

export const metadata: Metadata = { title: "Pedir demonstração do LegalOS" };

export default async function Demonstracao() {
  await exigirBusca();
  const m = await viewer();
  return (
    <>
      <Hero eyebrow="LegalOS" title="Peça uma demonstração">
        <p className="aud-lead">Mostramos como o LegalOS organiza processos, prazos e atendimento do escritório.</p>
      </Hero>
      <div className="aud-wrap aud-content">
        <AbasConsulta atual="inicio" />
        <section className="aud-card">
          <FormDemo nome={m?.name ?? ""} email={m?.email ?? ""} consentimento={CONSENTIMENTO_DEMO} />
        </section>
      </div>
    </>
  );
}
