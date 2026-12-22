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
  serverExternalPackages: ["@whiskeysockets/baileys", "pino", "qrcode", "web-push", "playwright-core"],
  poweredByHeader: false,
  // Server Actions: o padrão do Next é 1 MB, mas a interface aceita anexos e CSV de até 8 MB. A folga cobre o multipart
  // e fica abaixo dos 10 MB que o proxy guarda em memória.
  experimental: { serverActions: { bodySizeLimit: "9mb" } },
  reactStrictMode: true,
  // "Evolution" era o nome provisório da interface nova; o Lobby e os setores agora ficam em /escritorio.
  async redirects() {
    return [
      { source: "/evolution", destination: "/escritorio", permanent: true },
      { source: "/evolution/:path*", destination: "/escritorio/:path*", permanent: true },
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
      // O service worker nunca pode ficar preso em cache: atualizações precisam chegar na próxima abertura.
      { source: "/sw.js", headers: [{ key: "Cache-Control", value: "no-cache, no-store, must-revalidate" }, { key: "Service-Worker-Allowed", value: "/" }] },
    ];
  },
};

export default nextConfig;
