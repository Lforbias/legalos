import type { Metadata } from "next";
import "./consulta.css";

export const dynamic = "force-dynamic";
export const metadata: Metadata = {
  title: { default: "Consulta jurídica gratuita", template: "%s · LegalOS Busca" },
};

export default function Layout({ children }: { children: React.ReactNode }) {
  return children;
}
