import { Card, CardBody, CardHeader } from "@/components/ui/card";
import { can, type TenantContext } from "@/server/context";
import { listClocks } from "@/server/services/limitation.service";
import { LimitationList } from "./list";

/** Cartão "Prazo para ajuizar" da oportunidade ou do processo. Some quando não há relógio e não cabe anotar. */
export async function LimitationCard({ ctx, leadId, caseId, offerNew }: { ctx: TenantContext; leadId?: string | null; caseId?: string; offerNew: boolean }) {
  const clocks = await listClocks(ctx, { leadIds: leadId ? [leadId] : [], caseIds: caseId ? [caseId] : [] });
  const canValidate = can(ctx, "deadlines:validate");
  const canRecord = canValidate || can(ctx, caseId ? "deadlines:write" : "crm:write");
  const newOwner = offerNew && canRecord ? (caseId ? { caseId } : leadId ? { leadId } : null) : null;
  if (!clocks.length && !newOwner) return null;
  return (
    <Card data-testid="limitation-card">
      <CardHeader title="Prazo para ajuizar" description="Anote o fato que dispara o prazo. A data que vale é a confirmada por um advogado." />
      <CardBody>
        <LimitationList clocks={clocks} newOwner={newOwner} canRecord={canRecord} canValidate={canValidate} />
      </CardBody>
    </Card>
  );
}
