import type { Metadata, Viewport } from "next";
import { Inter_Tight } from "next/font/google";
import "./globals.css";
import { product } from "@/config/product";
import { PwaRegister } from "@/components/pwa/pwa-register";
import { THEME_SCRIPT } from "@/lib/theme-script";

// Baixada no build e servida pelo próprio app (a CSP só aceita fontes locais).
const interTight = Inter_Tight({ subsets: ["latin"], style: ["normal", "italic"], variable: "--font-inter-tight", display: "swap" });

// CSP com nonce exige renderização dinâmica (páginas estáticas não recebem o nonce).
export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: { default: product.name, template: `%s · ${product.name}` },
  description: product.tagline,
  robots: { index: false, follow: false },
  applicationName: product.name,
  icons: { apple: "/pwa/apple-touch-icon.png" },
  appleWebApp: { capable: true, title: product.name, statusBarStyle: "black-translucent" },
};

export const viewport: Viewport = {
  themeColor: [{ color: "#f5f7fa" }],
  width: "device-width",
  initialScale: 1,
};

// Aplica o tema salvo antes da primeira pintura e acompanha mudanças do sistema sem recarregar.

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="pt-BR" className={interTight.variable} data-theme="light" suppressHydrationWarning>
      <head>
        <script dangerouslySetInnerHTML={{ __html: THEME_SCRIPT }} />
      </head>
      <body>
        {children}
        <PwaRegister />
      </body>
    </html>
  );
}
