import { SectionLinks } from "@/components/layout/section-links";
import { legalMailArchivePreviewEnabled } from "@/lib/legalmail-archive-preview";
import { can, type TenantContext } from "@/server/context";

/** "Intimações" no menu: entrada, publicações, acervo e clientes informados em abas, cada uma com sua permissão. */
export function IntimacoesTabs({ ctx, current }: { ctx: TenantContext; current: "entrada" | "publicacoes" | "arquivo" | "informados" }) {
  const preview = legalMailArchivePreviewEnabled();
  const cases = can(ctx, "cases:read");
  const tabs = [
    { key: "entrada", href: "/caixa-de-entrada/entrada", label: "Entrada", on: preview && (ctx.isOwner || ctx.permissions.has("inbox:read")) },
    { key: "publicacoes", href: "/escritorio/juridico/publicacoes", label: "Publicações", on: cases },
    { key: "arquivo", href: "/caixa-de-entrada/arquivo", label: "Acervo judicial", on: preview && cases },
    { key: "informados", href: "/escritorio/juridico/clientes-informados", label: "Clientes informados", on: cases },
  ];
  return <SectionLinks label="Intimações" current={tabs.find((t) => t.key === current)!.href} links={tabs.filter((t) => t.on)} />;
}
