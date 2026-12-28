import { SectionLinks } from "@/components/layout/section-links";

/** Início tem duas visões: o meu dia e o escritório inteiro. */
export function HomeToggle({ current }: { current: "/escritorio" | "/escritorio?visao=escritorio" }) {
  return <SectionLinks label="Visão do Início" current={current} links={[{ href: "/escritorio", label: "Meu" }, { href: "/escritorio?visao=escritorio", label: "Escritório" }]} />;
}
