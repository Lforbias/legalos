import { NextResponse, type NextRequest } from "next/server";
import { publicUrl } from "@/lib/audience/policy";
import { digitosCnj, lerOab, linkOab, linkProcesso, linkTema } from "@/lib/busca/links";
import { temaPorSlug, TRIBUNAIS_DECISOES } from "@/lib/busca/temas";

export const dynamic = "force-dynamic";

/** Destino dos formulários da consulta: valida o que foi digitado e redireciona. Não chama o DJEN. */
export function GET(request: NextRequest) {
  const q = request.nextUrl.searchParams;
  const t = q.get("t");
  let destino: string | null = null;
  if (t === "processo") {
    const d = digitosCnj(q.get("numero") ?? "");
    destino = d ? linkProcesso(d) : null;
  } else if (t === "oab") {
    const o = lerOab(q.get("uf") ?? "", q.get("numero") ?? "");
    destino = o ? linkOab(o.uf, o.oab) : null;
  } else if (t === "tema") {
    const tema = temaPorSlug(q.get("tema") ?? "");
    const tribunal = q.get("tribunal") ?? "";
    destino = tema ? linkTema(tema.slug, TRIBUNAIS_DECISOES.includes(tribunal) ? tribunal : null) : null;
  }
  const erro = t === "processo" || t === "oab" || t === "tema" ? t : "entrada";
  return NextResponse.redirect(new URL(destino ?? `/consulta?erro=${erro}`, publicUrl()), 303);
}
