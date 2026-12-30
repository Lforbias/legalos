import Link from "next/link";
import { AccessDenied } from "@/components/layout/access-denied";
import { PageHeader } from "@/components/layout/page-header";
import { TabsNav } from "@/components/ui/tabs-nav";
import { formatDateTime } from "@/lib/dates/format";
import { GuruAssigneesImport } from "@/modules/daily-manager/manager/guru-import";
import { OverviewTab } from "@/modules/daily-manager/manager/overview";
import { RoutineTab } from "@/modules/daily-manager/manager/routine";
import { TeamTab } from "@/modules/daily-manager/manager/team";
import { Answered, DailyManagerReport, DailyManagerSettingsForm, RunDailyManager } from "@/modules/daily-manager/ui";
import { can } from "@/server/context";
import { requireTenant } from "@/server/session";
import { dailyManagerReport, getDailyManagerSettings } from "@/server/services/daily-manager.service";
import { listActiveMembers } from "@/server/services/members";

export const dynamic = "force-dynamic";
export const metadata = { title: "Gestor diário" };

export default async function DailyManagerPage({ searchParams }: { searchParams: Promise<{ aba?: string }> }) {
  const { ctx } = await requireTenant();
  if (!can(ctx, "whatsapp:read") || !can(ctx, "tasks:read")) return <AccessDenied />;
  const manage = can(ctx, "whatsapp:manage");
  const aba = (await searchParams).aba;
  const tab = manage && ["visao", "equipe", "rotina", "config"].includes(aba ?? "") ? aba! : "hoje";
  const config = tab === "config";
  const [report, settings, members] = await Promise.all([
    dailyManagerReport(ctx),
    config ? getDailyManagerSettings(ctx) : null,
    config ? listActiveMembers(ctx) : [],
  ]);
  return (
    <div className="mx-auto max-w-4xl space-y-5 pb-12">
      <PageHeader title="Gestor diário" description="Lê as conversas, cria as tarefas e sugere a resposta. Não envia mensagem a ninguém." actions={<Link className="text-sm underline" href="/atendimento">Voltar ao WhatsApp</Link>} />
      {manage && <TabsNav base="/atendimento/gestor" current={tab} tabs={[{ key: "hoje", label: "Pendências" }, { key: "visao", label: "Visão geral" }, { key: "equipe", label: "Equipe" }, { key: "rotina", label: "Rotina" }, { key: "config", label: "Configuração" }]} />}
      {tab === "visao" ? <OverviewTab ctx={ctx} /> : tab === "equipe" ? <>{can(ctx, "whatsapp:write") && <GuruAssigneesImport />}<TeamTab ctx={ctx} /></> : tab === "rotina" ? <RoutineTab ctx={ctx} /> : settings ? (
        <>
          <DailyManagerSettingsForm settings={settings} members={members} />
          {report && report.answered.length > 0 && <Answered pairs={report.answered} />}
        </>
      ) : (
        <>
          {manage && <RunDailyManager running={report?.run.status === "RUNNING"} progress={report?.run.total ? `${report.run.done} de ${report.run.total}` : "conversas"} />}
          {report
            ? <DailyManagerReport report={report} startedAt={formatDateTime(report.run.startedAt, ctx.timezone)} userId={ctx.userId} canResolve={can(ctx, "tasks:write")} />
            : <p className="text-sm text-muted">{manage ? "Nenhuma rodada ainda. Confira a Configuração e clique em Rodar agora." : "Nenhuma rodada ainda."}</p>}
        </>
      )}
    </div>
  );
}
