import { Globe } from "lucide-react";
import { DEPARTMENTS } from "@/config/evolution-navigation";
import { DepartmentHeader } from "@/components/evolution/department-header";
import { EmptyState } from "@/components/evolution/empty-state";
import { TabsNav } from "@/components/ui/tabs-nav";
import { CourtCatalogList } from "@/modules/court-catalog/court-catalog-ui";
import { ConnectionPanel } from "@/modules/court-catalog/connection-panel";
import { LinkagePanel } from "@/modules/court-catalog/linkage-panel";
import { SourcesAttention, SourcesScoreboard, sourcesNumbers } from "@/modules/court-catalog/sources-overview";
import { coverageOverview, linkageOverview } from "@/server/services/court-linkage.service";
import { can } from "@/server/context";
import { listCourtCatalog, getCourtCatalogSummary } from "@/server/services/court-catalog.service";
import { requireTenant } from "@/server/session";

const BASE = "/escritorio/juridico/fontes";
const TABS = ["geral", "tribunais", "acessos", "catalogo"] as const;
type Tab = (typeof TABS)[number];

export default async function FontesPage({ searchParams }: { searchParams: Promise<{ aba?: string }> }) {
  const { ctx } = await requireTenant();
  const dept = DEPARTMENTS.juridico;
  const description = "Onde o LegalOS busca os seus processos e se cada fonte está funcionando.";

  if (!can(ctx, "integrations:manage")) {
    return (
      <>
        <DepartmentHeader icon={Globe} color={dept.color} title="Fontes e conexões" description={description} />
        <EmptyState icon={Globe} title="Sem acesso a integrações" description="Seu perfil não tem permissão para gerenciar integrações e conexões com tribunais." />
      </>
    );
  }

  const sp = await searchParams;
  const tab: Tab = (TABS as readonly string[]).includes(sp.aba ?? "") ? (sp.aba as Tab) : "geral";
  const [linkage, coverage] = await Promise.all([linkageOverview(ctx), coverageOverview(ctx)]);
  const n = sourcesNumbers(linkage);
  const catalog = tab === "catalogo" ? await Promise.all([listCourtCatalog(ctx), getCourtCatalogSummary()]) : null;

  return (
    <>
      <DepartmentHeader icon={Globe} color={dept.color} title="Fontes e conexões" description={description} />
      <SourcesScoreboard linkage={linkage} coverage={coverage} />
      <TabsNav
        base={BASE}
        current={tab}
        compactOnMobile
        tabs={[
          { key: "geral", label: "Visão geral" },
          { key: "tribunais", label: "Tribunais", count: n.problems.length || undefined },
          { key: "acessos", label: "Acessos e credenciais" },
          { key: "catalogo", label: "Catálogo de tribunais" },
        ]}
      />
      {tab === "geral" ? <SourcesAttention linkage={linkage} coverage={coverage} timezone={ctx.timezone} /> : null}
      {tab === "tribunais" ? <LinkagePanel data={linkage} timezone={ctx.timezone} /> : null}
      {tab === "acessos" ? <ConnectionPanel /> : null}
      {catalog ? (
        <>
          <p className="mb-4 text-xs text-muted">Tribunais da Justiça Estadual, Federal e do Trabalho no Sul e Sudeste e a situação de cada conector.</p>
          <CourtCatalogList courts={catalog[0]} summary={catalog[1]} />
        </>
      ) : null}
    </>
  );
}
