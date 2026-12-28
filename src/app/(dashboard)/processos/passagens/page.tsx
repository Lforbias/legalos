import Link from "next/link";
import { AccessDenied } from "@/components/layout/access-denied";
import { PageHeader } from "@/components/layout/page-header";
import { RecordBackLink } from "@/components/layout/record-back-link";
import { Card, CardHeader } from "@/components/ui/card";
import { formatYmd } from "@/lib/dates/ymd";
import { can } from "@/server/context";
import { intakeQueue } from "@/server/services/case-intake.service";
import { requireTenant } from "@/server/session";

export const metadata = { title: "Casos para aceitar" };

type Item = Awaited<ReturnType<typeof intakeQueue>>["others"][number];

function Section({ title, empty, items }: { title: string; empty: string; items: Item[] }) {
  return (
    <Card className="mb-4">
      <CardHeader title={title} />
      <ul className="divide-y divide-border">
        {items.length === 0 ? <li className="px-4 py-3 text-sm text-muted">{empty}</li> : null}
        {items.map((i) => (
          <li key={i.id} className="px-4 py-3">
            <Link href={`/processos/${i.caseId}#passagem`} className="text-sm font-medium hover:underline">{i.caseTitle}</Link>
            <p className="text-xs text-muted">
              {i.sentBy} → {i.lawyer}
              {i.status === "PENDING" ? <> · responder até {formatYmd(i.dueOn)}{i.late ? <span className="text-danger"> (atrasado)</span> : null}</> : <> · falta: {i.reason}</>}
            </p>
          </li>
        ))}
      </ul>
    </Card>
  );
}

export default async function IntakeQueuePage() {
  const { ctx } = await requireTenant();
  if (!can(ctx, "cases:read")) return <AccessDenied />;
  const q = await intakeQueue(ctx);
  return (
    <div className="mx-auto max-w-4xl">
      <RecordBackLink href="/processos">Processos</RecordBackLink>
      <PageHeader title="Casos para aceitar" description="Quem fechou passa o caso; o advogado aceita, pede o que falta ou recusa com motivo. Sem resposta em 2 dias úteis, o dono é avisado." />
      <Section title="Esperando a sua resposta" empty="Nenhum caso esperando você." items={q.toAccept} />
      <Section title="Devolvidos para você completar" empty="Nada devolvido." items={q.toComplete} />
      <Section title="Em andamento" empty="Nenhuma outra passagem em aberto." items={q.others} />
    </div>
  );
}
