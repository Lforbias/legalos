import { LEGALOS_PLANS } from "@/config/pricing";
import { db } from "@/lib/db/client";
import { SchedulePrice } from "@/modules/platform/wave11-controls";
import { listScheduledPrices } from "@/server/services/platform-wave11.service";
import { ConfirmIdentity } from "@/modules/platform/wave10-controls";
import { CONFIRM_MINUTES, confirmedUntil } from "@/server/services/platform-wave10.service";
import { priceSurvey } from "@/server/services/platform-wave9.service";
import Link from "next/link";
import type { Metadata } from "next";
import { PageHeader } from "@/components/layout/page-header";
import { Card, CardBody, CardHeader } from "@/components/ui/card";
import { PlanEditor } from "@/modules/platform/admin-controls";
import { AdminSection, Kpi } from "@/modules/platform/admin-ui";
import { requirePlatform } from "@/server/platform";
import { formatDateTime } from "@/lib/dates/format";
import { PricePreview } from "@/modules/platform/price-preview";
import { payingByPlan, priceHistory } from "@/server/services/platform-wave6.service";
import { listPlans } from "@/server/services/platform.service";

export const metadata: Metadata = { title: "Administração — planos e preços" };
export const dynamic = "force-dynamic";

export default async function PlansPage() {
  const { pc } = await requirePlatform();
  const scheduled = await listScheduledPrices(pc);
  const internalPlans = (await db.plan.findMany({ select: { key: true, name: true } })).filter((p) => !LEGALOS_PLANS.some((o) => o.id === p.key));
  const confirmed = await confirmedUntil(pc);
  const survey = await priceSurvey(pc);
  const [plans, history, paying] = await Promise.all([listPlans(pc), priceHistory(pc), payingByPlan(pc)]);
  const official = plans.filter((p) => p.official);
  const internal = plans.filter((p) => !p.official);
  const groups = [
    { title: "Planos públicos (catálogo comercial)", items: official, empty: "Nenhum plano do catálogo foi sincronizado." },
    { title: "Planos internos (editáveis)", items: internal, empty: "Nenhum plano interno." },
  ];
  return (
    <div>
      <ConfirmIdentity until={confirmed} minutes={CONFIRM_MINUTES} />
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
                  <CardBody className="space-y-3">
                    <PlanEditor plan={p} />
                    <PricePreview paying={paying.get(p.id) ?? 0} priceCents={p.priceCents} />
                  </CardBody>
                </Card>
              ))}
            </div>
          )}
        </AdminSection>
      ))}
      <AdminSection title="Pesquisa de preço justo">
        <Card className="overflow-x-auto p-4 text-sm">
          <p className="mb-2 text-muted">Envie o endereço <Link href="/pesquisa-de-preco" className="underline">/pesquisa-de-preco</Link> a clientes e testes. Abaixo, o valor do meio de cada resposta, por mês.</p>
          {survey.length === 0 ? <p className="text-muted">Nenhuma resposta ainda.</p> : (
            <table className="w-full min-w-[520px] text-left tabular-nums">
              <thead className="text-xs text-muted"><tr><th className="py-1">Equipe</th><th>Respostas</th><th>Barato demais</th><th>Boa compra</th><th>Caro</th><th>Caro demais</th></tr></thead>
              <tbody>{survey.map((r) => <tr key={r.size} className="border-t border-border"><td className="py-1">{r.size}</td><td>{r.answers}</td><td>R$ {r.tooCheap}</td><td>R$ {r.cheap}</td><td>R$ {r.expensive}</td><td>R$ {r.tooExpensive}</td></tr>)}</tbody>
            </table>
          )}
        </Card>
      </AdminSection>
      <AdminSection title="Reajuste agendado">
        <Card className="p-4"><SchedulePrice plans={internalPlans} scheduled={scheduled} /></Card>
      </AdminSection>
      <AdminSection title="Histórico de preços">
        <Card className="p-4 text-sm">
          {history.length === 0 ? <p className="text-muted">Nenhuma mudança de preço registrada nos planos internos.</p> : (
            <ul className="divide-y divide-border">
              {history.map((h) => <li key={h.id} className="flex flex-wrap justify-between gap-2 py-1"><span>{h.plan}: {money(h.from)} → {money(h.to)}</span><span className="text-muted">{h.by} · {formatDateTime(h.at)}</span></li>)}
            </ul>
          )}
        </Card>
      </AdminSection>
    </div>
  );
}

const money = (cents: number | null) => (cents == null ? "sem preço" : (cents / 100).toLocaleString("pt-BR", { style: "currency", currency: "BRL" }));
