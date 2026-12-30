import type { Metadata } from "next";
import { PageHeader } from "@/components/layout/page-header";
import { Card, CardBody, CardHeader } from "@/components/ui/card";
import { PlanEditor } from "@/modules/platform/admin-controls";
import { AdminSection, Kpi } from "@/modules/platform/admin-ui";
import { requirePlatform } from "@/server/platform";
import { listPlans } from "@/server/services/platform.service";

export const metadata: Metadata = { title: "Administração — planos e preços" };
export const dynamic = "force-dynamic";

export default async function PlansPage() {
  const { pc } = await requirePlatform();
  const plans = await listPlans(pc);
  const official = plans.filter((p) => p.official);
  const internal = plans.filter((p) => !p.official);
  const groups = [
    { title: "Planos públicos (catálogo comercial)", items: official, empty: "Nenhum plano do catálogo foi sincronizado." },
    { title: "Planos internos (editáveis)", items: internal, empty: "Nenhum plano interno." },
  ];
  return (
    <div>
      <PageHeader title="Planos e preços" description="Os quatro planos públicos são sincronizados com o catálogo comercial central. Os registros internos continuam disponíveis para administrar assinaturas antigas. Mudanças de limites podem afetar o uso de quem já está no plano." />
      <div className="mb-6 grid grid-cols-2 gap-3 md:grid-cols-3">
        <Kpi label="Planos cadastrados" value={plans.length} />
        <Kpi label="Do catálogo público" value={official.length} hint="Somente consulta" />
        <Kpi label="Internos" value={internal.length} hint="Preço e limites editáveis" />
      </div>
      {groups.map((g) => (
        <AdminSection key={g.title} title={g.title}>
          {g.items.length === 0 ? <Card className="p-8 text-center text-sm text-muted">{g.empty}</Card> : (
            <div className="space-y-3">
              {g.items.map((p) => (
                <Card key={p.key}>
                  <CardHeader title={p.name} />
                  <CardBody><PlanEditor plan={p} /></CardBody>
                </Card>
              ))}
            </div>
          )}
        </AdminSection>
      ))}
    </div>
  );
}
