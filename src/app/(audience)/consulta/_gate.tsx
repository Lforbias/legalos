import Link from "next/link";
import { LINK_CADASTRO } from "@/lib/busca/links";
import "./gate.css";

/** Onde o teor apareceria para quem não tem conta pública. O texto em si nunca chega à página. */
export function TeorBloqueado() {
  return (
    <div className="aud-busca-bloqueio">
      <p>
        <b>Texto completo para quem tem conta.</b> <span className="aud-muted">A conta é gratuita e não pede senha.</span>
      </p>
      <Link className="aud-btn" href={LINK_CADASTRO} rel="nofollow">Criar conta ou entrar</Link>
    </div>
  );
}

/** Convite para conhecer o LegalOS, no fim das telas de resultado. */
export function ChamadaDemonstracao() {
  return (
    <section className="aud-card blue">
      <h3>Quer acompanhar isso sem precisar consultar?</h3>
      <p className="aud-muted">O LegalOS organiza processos, prazos e atendimento do escritório.</p>
      <Link className="aud-btn primary" href="/consulta/demonstracao">Pedir demonstração</Link>
    </section>
  );
}
