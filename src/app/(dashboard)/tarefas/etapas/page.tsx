import { requireTenant } from "@/server/session";
import { can } from "@/server/context";
import { AccessDenied } from "@/components/layout/access-denied";
import { PageHeader } from "@/components/layout/page-header";
import { SettingsNav } from "@/components/layout/settings-nav";
import { SETTINGS_ITEMS } from "@/config/settings";
import { listTaskStages } from "@/server/services/task-stage.service";
import { RecordBackLink } from "@/components/layout/record-back-link";
import { StageEditor } from "@/modules/tasks/stages-ui";
export const metadata = { title: "Etapas de tarefas" };
export default async function StagesPage() {
  const { ctx } = await requireTenant();
  if (!can(ctx, "organization:manage") || !can(ctx, "tasks:read")) return <AccessDenied />;
  const stages = await listTaskStages(ctx);
  return <div className="mx-auto max-w-5xl space-y-4"><SettingsNav items={SETTINGS_ITEMS} /><RecordBackLink href="/tarefas">Voltar às tarefas</RecordBackLink><PageHeader title="Etapas de tarefas" description="Crie etapas como Aguardando protocolo. O campo “Conta como” define se a tarefa segue aberta, concluída ou cancelada nos indicadores. Desativar preserva tarefas já classificadas." /><section aria-labelledby="nova-etapa" className="space-y-2"><h2 id="nova-etapa" className="text-sm font-semibold">Nova etapa</h2><StageEditor /></section><section aria-labelledby="etapas-criadas" className="space-y-2"><h2 id="etapas-criadas" className="text-sm font-semibold">Etapas criadas</h2>{stages.length ? stages.map(s => <StageEditor key={s.id} stage={s} />) : <p className="text-sm text-muted">Nenhuma etapa criada ainda.</p>}</section></div>;
}
