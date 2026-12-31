import { Domains } from "@/modules/platform/wave13-controls";
import { listDomains } from "@/server/services/office-domain.service";
import { DemoFill } from "@/modules/platform/wave12-controls";
import { demoCandidates } from "@/server/services/platform-wave12.service";
import { BillingPause } from "@/modules/platform/wave11-controls";
import { billingPauses } from "@/server/services/platform-wave11.service";
import { Card as PauseCard } from "@/components/ui/card";
import { ConfirmIdentity } from "@/modules/platform/wave10-controls";
import { CONFIRM_MINUTES, confirmedUntil } from "@/server/services/platform-wave10.service";
import type { Metadata } from "next";
import Link from "next/link";
import { PageHeader } from "@/components/layout/page-header";
import { Badge } from "@/components/ui/badge";
import { buttonVariants } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input, Select } from "@/components/ui/form";
import { formatDate, formatDateTime } from "@/lib/dates/format";
import { CreditsControl, OrgArchiveControl, OrgSuspendControl, SubscriptionControl } from "@/modules/platform/admin-controls";
import { SavedViews } from "@/modules/platform/wave5-controls";
import { listSavedViews } from "@/server/services/platform-wave5.service";
import { OfficeTagsControl } from "@/modules/platform/tools-controls";
import { allOfficeTags } from "@/server/services/platform-tools.service";
import { OwnerControl } from "@/modules/platform/people-controls";
import { TestAccountControl } from "@/modules/platform/metrics-controls";
import { LegalMailPilotButton } from "@/modules/legalmail/setup";
import { AdminSection, Kpi } from "@/modules/platform/admin-ui";
import { legalMailOfficeId } from "@/server/legalmail-access";
import { requirePlatform } from "@/server/platform";
import { platformCreditsSnapshot } from "@/server/services/credit.service";
import { listOrganizations, listPlans } from "@/server/services/platform.service";

export const metadata: Metadata = { title: "Administração — escritórios" };
export const dynamic = "force-dynamic";

export default async function OrgsPage({ searchParams }: { searchParams: Promise<{ q?: string; situacao?: string; etiqueta?: string; equipe?: string }> }) {
  const { pc } = await requirePlatform();
  const domains = await listDomains(pc);
  const demos = await demoCandidates();
  const pauses = await billingPauses(pc);
  const confirmed = await confirmedUntil(pc);
  const sp = await searchParams;
  const status = sp.situacao === "suspensos" ? "suspended" : sp.situacao === "ativos" ? "active" : sp.situacao === "teste" ? "test" : undefined;
  // os números do topo não contam contas de teste (a não ser quando a lista é só delas)
  const onlyTest = status === "test";
  const [r, plans, legalMailOffice] = await Promise.all([listOrganizations(pc, { q: sp.q, status, tag: sp.etiqueta, team: sp.equipe }), listPlans(pc), legalMailOfficeId()]);
  const tags = await allOfficeTags(pc);
  const views = await listSavedViews(pc);
  const query = new URLSearchParams(Object.entries({ q: sp.q, situacao: sp.situacao, etiqueta: sp.etiqueta, equipe: sp.equipe }).filter((e): e is [string, string] => Boolean(e[1]))).toString();
  const credits = await platformCreditsSnapshot(pc, r.items.map((o) => o.id));
  const STATUS: Record<string, string> = { TRIALING: "Em teste", ACTIVE: "Ativa", PAST_DUE: "Em atraso", CANCELED: "Cancelada" };
  const counted = r.items.filter((o) => onlyTest || !o.isTestAccount);
  return (
    <div>
      <ConfirmIdentity until={confirmed} minutes={CONFIRM_MINUTES} />
      <details className="mb-4 rounded-lg border border-border bg-surface p-3 text-sm">
        <summary className="cursor-pointer font-medium">Domínios de e-mail conferidos ({domains.rows.filter((d) => d.verifiedAt).length})</summary>
        <div className="mt-2 space-y-2"><p className="text-muted">Depois de conferido, quem confirmar um e-mail desse domínio é avisado de que o escritório já existe. Ninguém entra sem convite.</p><Domains offices={domains.offices} rows={domains.rows} /></div>
      </details>
      <details className="mb-4 rounded-lg border border-border bg-surface p-3 text-sm">
        <summary className="cursor-pointer font-medium">Escritório de demonstração</summary>
        <div className="mt-2 space-y-2"><p className="text-muted">Recria um cliente e um processo fictícios numa conta de teste, para mostrar ou treinar.</p><DemoFill offices={demos} /></div>
      </details>
      <details className="mb-4 rounded-lg border border-border bg-surface p-3 text-sm">
        <summary className="cursor-pointer font-medium">Pausar cobrança ({pauses.paused.length} pausadas)</summary>
        <PauseCard className="mt-2 space-y-2 p-3"><p className="text-muted">Registra a pausa e a data de volta. Não cancela nada no provedor de pagamento: se houver cobrança automática, pause lá também.</p><BillingPause offices={pauses.offices} paused={pauses.paused} /></PauseCard>
      </details>
      <PageHeader title="Escritórios" description="Suspender bloqueia o acesso de todos os membros e para as rotinas automáticas. Excluir remove o escritório da plataforma e preserva os dados no banco, com registro de auditoria. Contas de teste continuam funcionando, mas ficam fora dos números." />
      <form method="get" className="mb-4 flex flex-wrap gap-2" role="search" aria-label="Filtrar escritórios">
        <label htmlFor="q" className="sr-only">Buscar</label>
        <Input id="q" name="q" defaultValue={sp.q ?? ""} placeholder="Nome ou identificador" className="w-full sm:w-64" />
        <label htmlFor="situacao" className="sr-only">Situação</label>
        <Select id="situacao" name="situacao" defaultValue={sp.situacao ?? ""} className="w-full sm:w-44">
          <option value="">Todos</option>
          <option value="ativos">Ativos</option>
          <option value="suspensos">Suspensos</option>
          <option value="teste">Contas de teste</option>
        </Select>
        {tags.length ? (
          <Select name="etiqueta" aria-label="Etiqueta" defaultValue={sp.etiqueta ?? ""} className="w-full sm:w-44">
            <option value="">Todas as etiquetas</option>
            {tags.map((t) => <option key={t} value={t}>{t}</option>)}
          </Select>
        ) : null}
        <Select name="equipe" aria-label="Tamanho da equipe" defaultValue={sp.equipe ?? ""} className="w-full sm:w-44">
          <option value="">Qualquer equipe</option>
          <option value="SOLO">Sozinho</option>
          <option value="2_5">2 a 5 pessoas</option>
          <option value="6_15">6 a 15 pessoas</option>
          <option value="16_PLUS">16 ou mais</option>
        </Select>
        <button type="submit" className={buttonVariants({ variant: "secondary" })}>Filtrar</button>
        <a href="/api/admin/exportar/escritorios" download className={buttonVariants({ variant: "ghost" })}>Baixar lista</a>
      </form>
      <SavedViews key={query} views={views} query={query} filter={{ q: sp.q, status, tag: sp.etiqueta, team: sp.equipe }} count={r.items.length} />
      <div className="mb-6 grid grid-cols-2 gap-3 md:grid-cols-4">
        <Kpi label="Escritórios encontrados" value={onlyTest ? r.total : r.total - r.testTotal} hint={!onlyTest && r.testTotal ? `Mais ${r.testTotal} de teste, fora da conta` : undefined} />
        <Kpi label="Suspensos" value={counted.filter((o) => o.suspendedAt).length} hint="Na lista abaixo" />
        <Kpi label="Em teste" value={counted.filter((o) => o.plan?.status === "TRIALING").length} hint="Na lista abaixo" />
        <Kpi label="Pagamento em atraso" value={counted.filter((o) => o.plan?.status === "PAST_DUE").length} hint="Na lista abaixo" />
      </div>
      <AdminSection title="Lista de escritórios">
        {r.total > r.items.length ? <p className="mb-2 text-xs text-warning">Mostrando {r.items.length} de {r.total}.</p> : null}
        {r.items.length === 0 ? (
          <Card className="p-10 text-center text-sm text-muted">
            <p>Nenhum escritório encontrado.</p>
            {query ? <Link href="/admin/escritorios" className="mt-2 inline-block underline">Limpar filtros</Link> : null}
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
                    <div className="flex flex-wrap gap-1.5">
                      {o.adminTags.map((t) => <Badge key={t} tone="accent">{t}</Badge>)}
                      {o.isTestAccount ? <Badge tone="info">Conta de teste</Badge> : null}
                      {o.suspendedAt ? <Badge tone="danger">Suspenso</Badge> : <Badge tone="success">Ativo</Badge>}
                    </div>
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
                      <TestAccountControl orgId={o.id} isTest={o.isTestAccount} />
                      <OwnerControl orgId={o.id} />
                      <OfficeTagsControl orgId={o.id} tags={o.adminTags} />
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
