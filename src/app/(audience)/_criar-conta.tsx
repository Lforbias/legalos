"use client";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { LINK_CADASTRO } from "@/lib/busca/links";

/** Na consulta, "Criar conta" leva à conta gratuita do visitante; no resto do site, ao cadastro de escritório. */
export function CriarConta({ escritorio }: { escritorio: boolean }) {
  const consulta = usePathname().startsWith("/consulta");
  if (!consulta && !escritorio) return null;
  return (
    <Link className="aud-btn primary" href={consulta ? LINK_CADASTRO : "/register"} rel={consulta ? "nofollow" : undefined}>
      {consulta ? "Criar conta gratuita" : "Criar conta"}
    </Link>
  );
}
