import type { MetadataRoute } from "next";
import { publicUrl } from "@/lib/audience/policy";
export default function robots(): MetadataRoute.Robots {
  return {
    rules: {
      userAgent: "*",
      allow: ["/produto", "/blog", "/ferramentas", "/comunidade", "/consulta"],
      disallow: [
        "/admin",
        // páginas com dados de terceiros: não rastrear (cada visita consulta o Diário)
        "/consulta/processo/",
        "/consulta/oab/",
        "/consulta/ir",
        "/consulta/jurisprudencia?",
        "/api/",
        "/acesso",
        "/minha-conta",
        "/login",
        "/register",
        "/portal",
        "/transparencia",
      ],
    },
    sitemap: publicUrl("/sitemap.xml"),
  };
}
