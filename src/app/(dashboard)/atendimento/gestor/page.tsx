import Link from "next/link";
import { AccessDenied } from "@/components/layout/access-denied";
import { PageHeader } from "@/components/layout/page-header";
import { formatDateTime } from "@/lib/dates/format";
import { DailyManagerReport, DailyManagerSettingsForm, RunDailyManager } from "@/modules/daily-manager/ui";
import { can } from "@/server/context";
import { requireTenant } from "@/server/session";
import { dailyManagerReport, getDailyManagerSettings } from "@/server/services/daily-manager.service";
import { listActiveMembers } from "@/server/services/members";

export const dynamic = "force-dynamic";
export const metadata = { title: "Gestor diário" };

export default async function DailyManagerPage() {
  const { ctx } = await requireTenant();
  if (!can(ctx, "whatsapp:read") || !can(ctx, "tasks:read")) return <AccessDenied />;
  const manage = can(ctx, "whatsapp:manage");
  const [report, settings, members] = await Promise.all([
    dailyManagerReport(ctx),
    manage ? getDailyManagerSettings(ctx) : null,
    manage ? listActiveMembers(ctx) : [],
  ]);
  return (
    <div className="mx-auto max-w-4xl space-y-5 pb-12">
      <PageHeader title="Gestor diário" description="Lê as conversas, cria as tarefas e sugere a resposta. Não envia mensagem a ninguém." actions={<Link className="text-sm underline" href="/atendimento">Voltar ao WhatsApp</Link>} />
      {manage && <RunDailyManager running={report?.run.status === "RUNNING"} />}
      {report ? <DailyManagerReport report={report} startedAt={formatDateTime(report.run.startedAt, ctx.timezone)} /> : <p className="text-sm text-muted">Nenhuma rodada ainda.</p>}
      {settings && <DailyManagerSettingsForm settings={settings} members={members} />}
    </div>
  );
}
