import type { NextConfig } from "next";

const isProd = process.env.NODE_ENV === "production";

const securityHeaders = [
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "X-Frame-Options", value: "DENY" },
  { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
  { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=()" },
  ...(isProd ? [{ key: "Strict-Transport-Security", value: "max-age=63072000; includeSubDomains" }] : []),
];

const nextConfig: NextConfig = {
  // Para imagens Docker/implantação enxuta: BUILD_STANDALONE=1 npm run build, depois node .next/standalone/server.js
  ...(process.env.BUILD_STANDALONE === "1" ? { output: "standalone" as const } : {}),
  // Baileys é ESM puro e usa módulos nativos opcionais: não pode ser empacotado.
  serverExternalPackages: ["baileys", "baileys-voip", "node-datachannel", "pino", "qrcode", "web-push", "playwright-core"],
  // a ligação carrega um .wasm e um binário nativo que o rastreio do standalone não vê sozinho
  outputFileTracingIncludes: { "/**": ["./node_modules/baileys-voip/pkg/**", "./node_modules/node-datachannel/**"] },
  poweredByHeader: false,
  // Server Actions: o padrão do Next é 1 MB, mas a interface aceita anexos e CSV de até 8 MB. A folga cobre o multipart
  // e fica abaixo do que o proxy guarda em memória. O proxy corta o corpo no seu limite (padrão 10 MB), e o envio pelo
  // WhatsApp e a biblioteca do Chat aceitam 16 MB: daí os 17 MB.
  experimental: { serverActions: { bodySizeLimit: "9mb" }, proxyClientMaxBodySize: "17mb" },
  reactStrictMode: true,
  // "Evolution" era o nome provisório da interface nova; o Lobby e os setores agora ficam em /escritorio.
  async redirects() {
    return [
      { source: "/evolution", destination: "/escritorio", permanent: true },
      { source: "/evolution/:path*", destination: "/escritorio/:path*", permanent: true },
      // Telas juntadas: o resumo do escritório é uma visão do Início e as notificações são uma aba da Central.
      { source: "/dashboard", destination: "/escritorio?visao=escritorio", permanent: false },
      { source: "/notificacoes", destination: "/alertas?aba=mim", permanent: false },
    ];
  },
  async headers() {
    return [
      { source: "/:path*", headers: securityHeaders },
      ...["/atendimento", "/clientes/:id", "/crm/:id"].map((source) => ({
        source,
        headers: [{ key: "Permissions-Policy", value: "camera=(), microphone=(self), geolocation=()" }],
      })),
      // Só o endpoint autenticado e limitado a PDF/PNG/JPEG pode ser embutido pelo próprio app.
      { source: "/api/documents/:id", has: [{ type: "query", key: "inline", value: "1" }], headers: [{ key: "X-Frame-Options", value: "SAMEORIGIN" }] },
      // Assinatura própria: páginas públicas com link pessoal — nunca em cache, fora de buscadores e sem vazar o endereço por Referer.
      // Selfie ao vivo da verificação de identidade: a câmera só abre na página pública de assinatura (o resto do app mantém camera=()).
      { source: "/assinar/:token", headers: [{ key: "Permissions-Policy", value: "camera=(self), microphone=(), geolocation=()" }] },
      ...["/assinar/:path*", "/verificar/:path*"].map((source) => ({
        source,
        headers: [{ key: "Cache-Control", value: "no-store, max-age=0" }, { key: "X-Robots-Tag", value: "noindex, nofollow" }, { key: "Referrer-Policy", value: "no-referrer" }],
      })),
      // Modelos de rosto da selfie ao vivo: arquivos fixos (nome = versão), públicos porque o signatário não tem login.
      { source: "/face-models/:file", headers: [{ key: "Cache-Control", value: "public, max-age=604800, immutable" }] },
      // O PDF do pedido só é embutido pela própria página de assinatura.
      { source: "/assinar/:token/documento", headers: [{ key: "X-Frame-Options", value: "SAMEORIGIN" }] },
      // O service worker nunca pode ficar preso em cache: atualizações precisam chegar na próxima abertura.
      { source: "/sw.js", headers: [{ key: "Cache-Control", value: "no-cache, no-store, must-revalidate" }, { key: "Service-Worker-Allowed", value: "/" }] },
    ];
  },
};

export default nextConfig;
