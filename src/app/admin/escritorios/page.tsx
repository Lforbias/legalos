import type { Metadata } from "next";
import Link from "next/link";
import { PageHeader } from "@/components/layout/page-header";
import { Badge } from "@/components/ui/badge";
import { buttonVariants } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input, Select } from "@/components/ui/form";
import { formatDate, formatDateTime } from "@/lib/dates/format";
import { CreditsControl, OrgArchiveControl, OrgSuspendControl, SubscriptionControl } from "@/modules/platform/admin-controls";
import { LegalMailPilotButton } from "@/modules/legalmail/setup";
import { AdminSection, Kpi } from "@/modules/platform/admin-ui";
import { legalMailOfficeId } from "@/server/legalmail-access";
import { requirePlatform } from "@/server/platform";
import { platformCreditsSnapshot } from "@/server/services/credit.service";
import { listOrganizations, listPlans } from "@/server/services/platform.service";

export const metadata: Metadata = { title: "Administração — escritórios" };
export const dynamic = "force-dynamic";

export default async function OrgsPage({ searchParams }: { searchParams: Promise<{ q?: string; situacao?: string }> }) {
  const { pc } = await requirePlatform();
  const sp = await searchParams;
  const status = sp.situacao === "suspensos" ? "suspended" : sp.situacao === "ativos" ? "active" : undefined;
  const [r, plans, legalMailOffice] = await Promise.all([listOrganizations(pc, { q: sp.q, status }), listPlans(pc), legalMailOfficeId()]);
  const credits = await platformCreditsSnapshot(pc, r.items.map((o) => o.id));
  const STATUS: Record<string, string> = { TRIALING: "Em teste", ACTIVE: "Ativa", PAST_DUE: "Em atraso", CANCELED: "Cancelada" };
  return (
    <div>
      <PageHeader title="Escritórios" description="Suspender bloqueia o acesso de todos os membros e para as rotinas automáticas. Excluir remove o escritório da plataforma e preserva os dados no banco, com registro de auditoria." />
      <form method="get" className="mb-4 flex flex-wrap gap-2" role="search" aria-label="Filtrar escritórios">
        <label htmlFor="q" className="sr-only">Buscar</label>
        <Input id="q" name="q" defaultValue={sp.q ?? ""} placeholder="Nome ou identificador" className="w-full sm:w-64" />
        <label htmlFor="situacao" className="sr-only">Situação</label>
        <Select id="situacao" name="situacao" defaultValue={sp.situacao ?? ""} className="w-full sm:w-44">
          <option value="">Todos</option>
          <option value="ativos">Ativos</option>
          <option value="suspensos">Suspensos</option>
        </Select>
        <button type="submit" className={buttonVariants({ variant: "secondary" })}>Filtrar</button>
      </form>
      <div className="mb-6 grid grid-cols-2 gap-3 md:grid-cols-4">
        <Kpi label="Escritórios encontrados" value={r.total} />
        <Kpi label="Suspensos" value={r.items.filter((o) => o.suspendedAt).length} hint="Na lista abaixo" />
        <Kpi label="Em teste" value={r.items.filter((o) => o.plan?.status === "TRIALING").length} hint="Na lista abaixo" />
        <Kpi label="Pagamento em atraso" value={r.items.filter((o) => o.plan?.status === "PAST_DUE").length} hint="Na lista abaixo" />
      </div>
      <AdminSection title="Lista de escritórios">
        {r.total > r.items.length ? <p className="mb-2 text-xs text-warning">Mostrando {r.items.length} de {r.total}.</p> : null}
        {r.items.length === 0 ? (
          <Card className="p-10 text-center text-sm text-muted">
            <p>Nenhum escritório encontrado.</p>
            {sp.q || status ? <Link href="/admin/escritorios" className="mt-2 inline-block underline">Limpar filtros</Link> : null}
          </Card>
        ) : (
          <ul className="space-y-3" aria-label="Escritórios">
            {r.items.map((o) => (
              <li key={o.id}>
                <Card>
                  <div className="flex flex-wrap items-start justify-between gap-2 border-b border-border px-4 py-3">
                    <div className="min-w-0">
                      <h3 className="break-words font-medium">{o.name}</h3>
                      <p className="break-all text-xs text-muted">{o.slug} · criado em {formatDate(o.createdAt)}</p>
                      {o.suspendedAt && o.suspendedReason ? <p className="mt-1 break-words text-xs text-muted">{o.suspendedReason}</p> : null}
                    </div>
                    {o.suspendedAt ? <Badge tone="danger">Suspenso</Badge> : <Badge tone="success">Ativo</Badge>}
                  </div>
                  <dl className="grid grid-cols-2 gap-3 px-4 py-3 text-sm sm:grid-cols-3 lg:grid-cols-6">
                    <Metric label="Membros (2FA)">{o.members} ({o.mfaMembers})</Metric>
                    <Metric label="Processos">{o.cases}</Metric>
                    <Metric label="Intimações abertas">{o.openNotices}</Metric>
                    <Metric label="IA 30 d (tokens)">{o.ai30Tokens.toLocaleString("pt-BR")}</Metric>
                    <Metric label="Armazenamento">{(o.storageBytes / 1048576).toFixed(1).replace(".", ",")} MB</Metric>
                    <Metric label="Última atividade">{o.lastActivity ? formatDateTime(o.lastActivity) : "—"}</Metric>
                  </dl>
                  <div className="grid gap-4 border-t border-border px-4 py-3 text-xs md:grid-cols-3">
                    <div>
                      <p className="mb-1 font-medium text-muted">Plano e créditos</p>
                      {o.plan ? (
                        <>
                          <p className="font-medium">{o.plan.name}</p>
                          <p className="text-muted">{STATUS[o.plan.status] ?? o.plan.status}{o.plan.status === "TRIALING" && o.plan.trialEndsAt ? ` até ${formatDate(o.plan.trialEndsAt)}` : ""}{o.plan.status === "ACTIVE" && o.plan.currentPeriodEnd ? ` até ${formatDate(o.plan.currentPeriodEnd)}` : ""}</p>
                        </>
                      ) : <p className="text-muted">Sem assinatura</p>}
                      <SubscriptionControl orgId={o.id} plans={plans} current={o.plan ? { planKey: o.plan.key, status: o.plan.status } : null} />
                      <CreditsControl orgId={o.id} enabled={credits.get(o.id)?.enabled ?? false} balance={credits.get(o.id)?.balance ?? 0} />
                    </div>
                    <div>
                      <p className="mb-1 font-medium text-muted">Integrações</p>
                      <p>{[o.aiEnabled ? "IA" : null, o.datajudEnabled ? "DataJud" : null, o.djenMonitors ? `DJEN ${o.djenMonitors}` : null, o.courtConnections ? `PJe ${o.courtConnections}` : null].filter(Boolean).join(", ") || "—"}</p>
                      {legalMailOffice === o.id ? <p className="mt-2 font-medium">LegalMail liberado</p> : !legalMailOffice && !o.suspendedAt ? <LegalMailPilotButton officeId={o.id} officeName={o.name} /> : null}
                    </div>
                    <div>
                      <p className="mb-1 font-medium text-muted">Acesso e exclusão</p>
                      <OrgSuspendControl orgId={o.id} suspended={Boolean(o.suspendedAt)} />
                      <div className="mt-3 border-t border-border pt-1">
                        <OrgArchiveControl orgId={o.id} name={o.name} suspended={Boolean(o.suspendedAt)} />
                      </div>
                    </div>
                  </div>
                </Card>
              </li>
            ))}
          </ul>
        )}
      </AdminSection>
    </div>
  );
}

function Metric({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div>
      <dt className="text-xs text-muted">{label}</dt>
      <dd className="tabular-nums">{children}</dd>
    </div>
  );
}
