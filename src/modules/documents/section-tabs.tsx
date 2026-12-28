import { SectionLinks } from "@/components/layout/section-links";

/** Assinaturas é uma aba de Documentos (as duas pedem documents:read). */
export function DocumentTabs({ current }: { current: "/documentos" | "/assinaturas" }) {
  return <SectionLinks label="Documentos e assinaturas" current={current} links={[{ href: "/documentos", label: "Arquivos" }, { href: "/assinaturas", label: "Assinaturas" }]} />;
}
