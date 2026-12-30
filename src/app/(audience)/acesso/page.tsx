import type { Metadata } from "next";
import Link from "next/link";
import { originSchema } from "@/lib/audience/policy";
import { settings } from "@/server/audience/store";
import { AuthForm } from "../_forms";
export const metadata: Metadata = {
  title: "Conta gratuita — criar conta ou entrar",
  robots: { index: false, follow: false },
};
export default async function Access({
  searchParams,
}: {
  searchParams: Promise<{ origem?: string; erro?: string }>;
}) {
  const s = await searchParams,
    origin = originSchema.safeParse(s.origem);
  // termos ainda em minuta: o servidor recusa o envio, então nem mostramos o formulário
  const open = (await settings()).legal_approved;
  const busca = origin.success && origin.data === "busca";
  return (
    <section className="aud-auth">
      <div className="aud-auth-intro">
        <div className="aud-eyebrow">Conta gratuita</div>
        <h1>{busca ? "Entre para ler o texto completo" : "Entre para salvar seus cálculos"}</h1>
        <p className="aud-lead">
          {busca
            ? "Com a conta, você lê o texto completo das publicações encontradas na consulta."
            : "Com a conta, você salva o resultado das calculadoras."}
        </p>
        {busca && <p>✓ Ler o texto completo das publicações do Diário de Justiça</p>}
        <p>✓ Salvar o resultado das ferramentas em PDF</p>
        <p>{busca ? "Depois de entrar, faça a consulta de novo para ver o texto." : "Comunidade e blog em breve."}</p>
        <p className="aud-muted" style={{ marginTop: 32, color: "#bec6d8" }}>
          Não compartilhe CPF, CNPJ nem número de processo. A conta não dá
          acesso ao sistema do escritório.
        </p>
      </div>
      <div className="aud-auth-form">
        {open ? (
          <AuthForm
            origin={origin.success ? origin.data : "blog"}
            google={Boolean(
              process.env.AUDIENCE_GOOGLE_CLIENT_ID &&
              process.env.AUDIENCE_GOOGLE_CLIENT_SECRET,
            )}
            error={s.erro}
          />
        ) : (
          <div className="aud-card">
            <h2 style={{ marginTop: 0 }}>Conta gratuita ainda fechada</h2>
            <p className="aud-muted">
              O cadastro abrirá após a revisão dos{" "}
              <Link className="aud-link" href="/transparencia/termos">termos</Link> e da{" "}
              <Link className="aud-link" href="/transparencia/privacidade">política de privacidade</Link>.
            </p>
            <p className="aud-muted">
              É cliente do sistema do escritório? <Link className="aud-link" href="/login">Entrar no sistema</Link>.
            </p>
          </div>
        )}
      </div>
    </section>
  );
}
