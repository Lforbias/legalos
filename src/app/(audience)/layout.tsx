import type { Metadata } from "next";
import Link from "next/link";
import { Brand } from "@/components/layout/brand";
import { viewer } from "@/server/audience/auth";
import { buscaAtiva } from "@/server/busca/service";
import { publicUrl } from "@/lib/audience/policy";
import "./audience.css";
import { CriarConta } from "./_criar-conta";
import { pricingIsPublic } from "@/lib/public-pricing";
import { canSignUp } from "../(public)/produto/site-shell";
export const metadata: Metadata = {
  title: {
    default: "LegalOS — conteúdo e ferramentas",
    template: "%s · LegalOS",
  },
  metadataBase: new URL(publicUrl()),
  robots: { index: true, follow: true },
};
const nav: [string, string][] = [
  ["/produto", "Início"],
  ["/produto/recursos", "Recursos"],
  ["/blog", "Blog"],
  ["/ferramentas", "Ferramentas"],
  ["/comunidade", "Comunidade"],
  ["/produto/precos", "Preços"],
  ["/produto/desktop", "Desktop"],
  ["/produto/contato", "Contato"],
];
export default async function Layout({
  children,
}: {
  children: React.ReactNode;
}) {
  const m = await viewer();
  const busca: [string, string][] = (await buscaAtiva()) ? [["/consulta", "Consulta"]] : [];
  const links = [...nav.slice(0, 2), ...busca, ...nav.slice(2)].filter(([href]) => href !== "/produto/precos" || pricingIsPublic());
  return (
    <div className="audience force-light">
      <header className="aud-head force-dark">
        <div className="aud-wrap">
          <Link className="aud-brand" href="/produto">
            <Brand />
          </Link>
          <nav aria-label="Principal" className="aud-nav">
            {links.map(([href, label]) => (
              <Link key={href} href={href}>
                {label}
              </Link>
            ))}
          </nav>
          <div className="aud-access">
            {m ? <Link href="/minha-conta">Minha conta</Link> : null}
            <Link href="/login">Entrar</Link>
            <CriarConta escritorio={canSignUp()} />
          </div>
        </div>
      </header>
      <main>{children}</main>
      <footer className="aud-footer force-dark">
        <div className="aud-wrap">
          <div>
            <Link className="aud-brand" href="/produto">
              <Brand />
            </Link>
            <p>
              Jurídico e WhatsApp conectados à rotina do escritório. Desktop para
              reunir o contexto de cada cliente e RUTE para apoiar a equipe.
            </p>
          </div>
          <div>
            <b>Explorar</b>
            {links.slice(2, 6 + busca.length).map(([href, label]) => (
              <Link href={href} key={href}>
                {label}
              </Link>
            ))}
          </div>
          <div>
            <b>Acesso</b>
            <Link href="/acesso">Acesso à comunidade</Link>
            <Link href="/login">Entrar</Link>
            <Link href="/produto/contato">Pedir demonstração</Link>
          </div>
          <div>
            <b>Transparência</b>
            <Link href="/blog/como-produzimos">Como produzimos</Link>
            <Link href="/blog/correcoes">Correções</Link>
            <Link href="/transparencia/termos">Termos de uso</Link>
            <Link href="/transparencia/privacidade">
              Política de privacidade
            </Link>
            <Link href="/comunidade/regras">Regras da comunidade</Link>
          </div>
        </div>
      </footer>
    </div>
  );
}
