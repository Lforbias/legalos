import { BOX_AVAILABLE } from "@/lib/box-retirement";
import { CASE_NATURE_LABEL, type PreStage } from "@/modules/cases/schemas";
import { PreStageControl, PromoteToJudicialForm } from "@/modules/cases/pre-case-ui";
import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { Lock } from "lucide-react";
import { AccessDenied } from "@/components/layout/access-denied";
import { PageHeader } from "@/components/layout/page-header";
import { RecordBackLink } from "@/components/layout/record-back-link";
import { PageActionsMenu } from "@/components/layout/page-actions-menu";
import { Badge } from "@/components/ui/badge";
import { buttonVariants } from "@/components/ui/button";
import { Card, CardBody, CardHeader } from "@/components/ui/card";
import { CaseSectionsNav } from "@/modules/cases/case-sections-nav";
import { formatDate, formatDateTime } from "@/lib/dates/format";
import { NotFoundError } from "@/lib/permissions/check";
import { formatCnj, CNJ_SEGMENTS, isValidCnj, parseCnj } from "@/lib/validation/br-documents";
import { uuidSchema } from "@/lib/validation/common";
import { formatMoneyBR } from "@/lib/validation/money";
import { listEntries } from "@/server/services/finance.service";
import { pixQuickChargeInfo } from "@/server/services/fee-pix-itau.service";
import { QuickPixButton } from "@/modules/finance/pix-itau-ui";
import { ArchiveCaseButton, MembersPanel, NoteForm, PartiesPanel, StatusControl } from "@/modules/cases/case-panels";
import { CASE_STATUS_LABEL } from "@/modules/cases/schemas";
import { deadlineDue, DUE_BADGE, dueText, STATUS_TONE } from "@/modules/deadlines/tone";
import { DEADLINE_STATUS_LABEL } from "@/modules/deadlines/schemas";
import { TASK_STATUS_LABEL } from "@/modules/tasks/schemas";
import { listDeadlinesForCase } from "@/server/services/deadline.service";
import { CaseShareToggle } from "@/modules/portal/share-toggle";
import { listPetitions } from "@/server/services/petition.service";
import { PETITION_STATUS_LABEL, PETITION_STATUS_TONE, type PetitionStatusKey } from "@/modules/petitions/schemas";
import { NOTICE_KIND_LABEL, NOTICE_STATUS_LABEL } from "@/modules/inbox/schemas";
import { LegalMailHistoryButton } from "@/modules/legalmail/history-button";
import { canReadLegalMailInFunc, canSyncLegalMailHistory } from "@/server/legalmail-access";
import { listCaseNoticesForFunc } from "@/server/services/notice.service";
import { listTasksForCase } from "@/server/services/task.service";
import { dateToYmd, formatYmd } from "@/lib/dates/ymd";
import { AcervoButton, CaseNotesPanel, CustomValuesCard } from "@/modules/cases/extras-ui";
import { listCaseNotes, listNoteHistory } from "@/server/services/case-note.service";
import { listCustomFields } from "@/server/services/custom-field.service";
import { DocumentsPanel } from "@/modules/documents/documents-panel";
import { can } from "@/server/context";
import { MniAutosButton, MniConsultButton } from "@/modules/mni/mni-ui";
import { connectionForCase } from "@/server/services/mni.service";
import { DatajudSyncButton } from "@/modules/cases/datajud-button";
import { datajudStatus } from "@/server/services/datajud.service";
import { CASE_EVENTS_MAX, CASE_EVENTS_PAGE, countCaseEvents, getCase, listAssignableMembers, listCaseEvents } from "@/server/services/case.service";
import { listDocuments } from "@/server/services/document.service";
import { SendClientCard } from "@/modules/whatsapp/send-client-card";
import { caseMessageTargets } from "@/server/services/chat-send.service";
import { RunPackageCard } from "@/modules/kanban/packages-ui";
import { listPackages, listRunsForCase } from "@/server/services/workflow-package.service";
import { listBoards } from "@/server/services/kanban.service";
import { todayYmd } from "@/lib/dates/ymd";
import { APPEAL_STATUS_LABEL, DEGREE_LABEL, FEE_KIND_LABEL } from "@/modules/cases/case-extras-schemas";
import { AppealForm, EditableAppeal, FeeForm, IndexTools, LinkForm, RemoveAppeal, RemoveFee, RemoveLink, ValuationForm } from "@/modules/cases/more-ui";
import { INDEX_LABEL, INDEX_SERIES } from "@/lib/finance/correction";
import { consolidatedHistory, getValuation, listAppeals, listCaseFees, listCaseLinks } from "@/server/services/case-extras.service";
import { indexCoverage } from "@/server/services/monetary-index.service";
import { listCaseOptions } from "@/server/services/case.service";
import { LinkedDocumentsCard } from "@/modules/documents/linked-ui";
import { SignaturesPanel } from "@/modules/signatures/signatures-panel";
import { listLinkedDocuments } from "@/server/services/linked-document.service";
import { listPublicDjenNoticesForCase } from "@/server/services/public-judicial.service";
import { PlainUpdatesPanel } from "@/modules/portal/plus-ui";
import { listPortalUpdatesForCase } from "@/server/services/portal-plus.service";
import { listCalculations } from "@/server/services/calculation.service";
import { CALC_KIND_LABEL, enabledCalcKinds } from "@/modules/calculos/schemas";
import { requireTenant } from "@/server/session";
import { TimelineTree } from "@/modules/cases/timeline-tree";
import { ConsolidatedHistoryPanel } from "@/modules/cases/consolidated-history-panel";
import { CaseChatPanel } from "@/modules/whatsapp/case-chat-panel";
import { TjspEprocSyncButton } from "@/modules/cases/tjsp-eproc-sync-button";
import { CaseCourtMenu, CourtLinkBadge } from "@/modules/cases/case-court-menu";
import { CaseCoverageLine } from "@/modules/court-catalog/coverage-panel";
import { JurimetryCard } from "@/modules/jurimetry/jurimetry-card";
import { caseCoverage } from "@/server/services/court-linkage.service";
import { instancesForEvents, INSTANCE_ORDER } from "@/server/services/case-monitoring.service";

export const metadata: Metadata = { title: "Processo" };

const TONE = { ACTIVE: "success", SUSPENDED: "warning", ARCHIVED: "neutral", CLOSED: "neutral" } as const;

function Item({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div>
      <dt className="text-xs text-muted">{label}</dt>
      <dd className="mt-0.5 text-sm">{children || <span className="text-muted">—</span>}</dd>
    </div>
  );
}

export default async function CaseDetailPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ aba?: string; fonte?: string; conversa?: string; limite?: string }>;
}) {
  const { ctx, organization } = await requireTenant();
  if (!can(ctx, "cases:read")) return <AccessDenied />;
  const parsed = uuidSchema.safeParse((await params).id);
  if (!parsed.success) notFound();
  const c = await getCase(ctx, parsed.data).catch((e) => (e instanceof NotFoundError ? null : Promise.reject(e)));
  if (!c) notFound();

  const canWrite = can(ctx, "cases:write");
  const dj = canWrite && c.number && !c.confidential ? await datajudStatus(ctx) : null;
  const showDatajud = Boolean(dj?.keyConfigured && dj.orgEnabled);
  const mni = BOX_AVAILABLE && canWrite && c.number && !c.confidential ? await connectionForCase(ctx, c.id).catch(() => null) : null;
  const canDocs = can(ctx, "documents:read");
  const canDeadlines = can(ctx, "deadlines:read");
  const canTasks = can(ctx, "tasks:read");
  const canSyncLegalMail = canWrite && Boolean(c.number && isValidCnj(c.number)) && await canSyncLegalMailHistory(ctx);
  const canNotices = can(ctx, "inbox:read") || await canReadLegalMailInFunc(ctx);
  const canPetitions = can(ctx, "petitions:read");
  const tabs = [
    { key: "resumo", label: "Resumo" },
    { key: "partes", label: "Partes", count: c.parties.length },
    ...(canDeadlines || canTasks ? [{ key: "atividades", label: "Atividades" }] : []),
    { key: "historico", label: "Histórico" },
    { key: "andamentos", label: "Movimentações do tribunal" },
    { key: "notas", label: "Notas" },
    { key: "publicacoes", label: "Publicações" },
    ...(canNotices ? [{ key: "intimacoes", label: "Intimações" }] : []),
    ...(canDocs ? [{ key: "documentos", label: "Documentos" }] : []),
    ...(canPetitions ? [{ key: "peticoes", label: "Petições" }] : []),
    ...(can(ctx, "finance:read") ? [{ key: "honorarios", label: "Honorários" }] : []),
    ...(can(ctx, "cases:write") ? [{ key: "portal", label: "Portal do cliente" }] : []),
    { key: "recursos", label: "Recursos e apensos" },
    { key: "valores", label: "Valores" },
    { key: "equipe", label: "Equipe", count: c.members.length },
  ];
  const sp = await searchParams;
  const watch = c.number && c.courtMonitoring && c.status !== "CLOSED" ? await caseCoverage(ctx, c.id).catch(() => null) : null;
  // links antigos (?aba=prazos / ?aba=tarefas) caem na aba única de Atividades
  const wanted = sp.aba === "prazos" || sp.aba === "tarefas" ? "atividades" : sp.aba;
  const tab = tabs.some((t) => t.key === wanted) ? (wanted as string) : "resumo";
  const tz = organization.timezone;
  const cnj = c.number ? parseCnj(c.number) : null;
  const caseDeadlines = tab === "atividades" && canDeadlines ? await listDeadlinesForCase(ctx, c.id) : null;
  const caseNotices = tab === "intimacoes" && canNotices ? await listCaseNoticesForFunc(ctx, c.id) : null;
  const publicNotices = tab === "publicacoes" ? await listPublicDjenNoticesForCase(ctx, c.id) : null;
  const caseTasks = tab === "atividades" && canTasks ? await listTasksForCase(ctx, c.id) : null;
  const casePetitions = tab === "peticoes" && canPetitions ? await listPetitions(ctx, { caseId: c.id }) : null;
  const caseNotes = tab === "notas" ? await listCaseNotes(ctx, c.id) : null;
  const noteHistory = tab === "notas" ? await listNoteHistory(ctx, c.id) : [];
  const customDefs = tab === "resumo" ? await listCustomFields(ctx) : [];
  const feesData = tab === "honorarios" && can(ctx, "finance:read") ? await listCaseFees(ctx, c.id) : null;
  const caseReceivables = feesData ? await listEntries(ctx, { kind: "RECEIVABLE", caseId: c.id, status: "aberto" }) : null;
  const casePix = caseReceivables ? await pixQuickChargeInfo(ctx, caseReceivables.items) : {};
  const appealsData = tab === "recursos" ? await listAppeals(ctx, c.id) : null;
  const linksData = tab === "recursos" ? await listCaseLinks(ctx, c.id) : null;
  const linkOptions = tab === "recursos" && canWrite ? (await listCaseOptions(ctx)).filter((o) => o.id !== c.id) : [];
  const valuation = tab === "valores" ? await getValuation(ctx, c.id) : null;
  const coverage = tab === "valores" ? await indexCoverage(ctx) : [];
  const caseCalcs = tab === "valores" ? await listCalculations(ctx, { caseId: c.id }) : [];
  const portalUpdates = tab === "portal" ? await listPortalUpdatesForCase(ctx, c.id) : [];
  const history = tab === "historico" ? await consolidatedHistory(ctx, c.id) : null;
  const responsible = c.members.find((m) => m.role === "RESPONSIBLE");

  return (
    <div className="mx-auto max-w-7xl">
      <RecordBackLink href="/processos">Processos</RecordBackLink>
      <PageHeader
        title={c.title}
        description={c.number ? `Nº ${formatCnj(c.number)}` : c.legacyNumber ? `Nº ${c.legacyNumber}` : (CASE_NATURE_LABEL[c.nature as keyof typeof CASE_NATURE_LABEL] ?? "Caso")}
        actions={
          <div className="flex flex-wrap items-center gap-2">
            {BOX_AVAILABLE && canDocs ? <Link href={`/processos/${c.id}/autos`} className={buttonVariants({ variant: "secondary" })}>Autos digitais</Link> : null}
            {c.confidential ? (
              <Badge tone="warning">
                <Lock className="mr-1 h-3 w-3" aria-hidden /> Sigiloso
              </Badge>
            ) : null}
            <Badge tone={TONE[c.status]}>{CASE_STATUS_LABEL[c.status]}</Badge>
            {c.archivedAt ? <Badge>Acervo</Badge> : null}
            {can(ctx, "ai:use") ? (
              <PageActionsMenu label="Mais ações do processo" items={[
                { href: `/ia?processo=${c.id}`, label: "Perguntar à IA sobre este processo" },
              ]} />
            ) : null}
            {canSyncLegalMail ? <LegalMailHistoryButton caseId={c.id} /> : null}
            {showDatajud ? <DatajudSyncButton caseId={c.id} /> : null}
            {canWrite && (/\bTJSP\b/i.test(c.court ?? "") || (c.number ?? "").replace(/\D/g, "").slice(13, 16) === "826") ? <TjspEprocSyncButton caseId={c.id} /> : null}
            {c.datajudSyncedAt && (c.datajudClass || c.datajudCourtUnit) ? <p className="mt-2 text-xs text-muted">DataJud · {[c.datajudClass ? `Classe ${c.datajudClass}` : null, c.datajudCourtUnit].filter(Boolean).join(" · ")}</p> : null}
            {mni ? <MniConsultButton caseId={c.id} label={mni.label} /> : null}
            {mni && can(ctx, "documents:write") ? <MniAutosButton caseId={c.id} label={mni.label} /> : null}
            {c.number ? <span className="inline-flex items-center gap-1 text-xs text-muted"><CourtLinkBadge monitoring={c.courtMonitoring} />{c.courtMonitoring ? "Vinculado ao tribunal" : "Desvinculado do tribunal"}</span> : null}
            {canWrite ? <CaseCourtMenu caseId={c.id} monitoring={c.courtMonitoring} closed={c.status === "CLOSED"} canWrite={canWrite} /> : null}
            {watch ? <div className="basis-full"><CaseCoverageLine data={watch} /></div> : null}
          </div>
        }
      />
      <CaseSectionsNav base={`/processos/${c.id}`} current={tab} tabs={tabs} />

      {tab === "resumo" ? (
        <div className="grid gap-4 lg:grid-cols-3">
          <Card className="lg:col-span-2">
            <CardHeader title="Dados do processo" />
            <CardBody>
              <dl className="grid gap-4 sm:grid-cols-2">
                <Item label="Número CNJ">{c.number}</Item>
                <Item label="Número antigo / outro">{c.legacyNumber}</Item>
                <Item label="Natureza">{CASE_NATURE_LABEL[c.nature as keyof typeof CASE_NATURE_LABEL]}</Item>
                <Item label="Departamento">{c.department?.name ?? "Sem departamento"}</Item>
                <Item label="Área jurídica">{c.area}</Item>
                <Item label="Fase">{c.phase}</Item>
                <Item label="Tribunal / órgão">{c.court}</Item>
                <Item label="Vara / unidade">{c.courtUnit}</Item>
                <Item label="UF">{c.courtState}</Item>
                <Item label="Ramo da Justiça (pelo número CNJ)">{cnj ? CNJ_SEGMENTS[cnj.segment] : null}</Item>
                <Item label="Data de distribuição">{c.distributedAt ? formatDate(c.distributedAt, "UTC") : null}</Item>
                <Item label="Valor da causa">{c.claimValue ? formatMoneyBR(c.claimValue.toString()) : null}</Item>
                <div className="sm:col-span-2">
                  <Item label="Assunto">{c.subject ? <span className="whitespace-pre-wrap">{c.subject}</span> : null}</Item>
                </div>
                <div className="sm:col-span-2">
                  <Item label="Observações internas">{c.notes ? <span className="whitespace-pre-wrap">{c.notes}</span> : null}</Item>
                </div>
              </dl>
            </CardBody>
          </Card>
          <div className="space-y-4">
            <SendClientCard targets={await caseMessageTargets(ctx, c.id, organization.name)} source="case" caseId={c.id} />
            {c.nature === "CASE" ? (
              <Card>
                <CardHeader title="Pré-processual" description="Antes de existir ação judicial." />
                <CardBody className="space-y-3">
                  <PreStageControl caseId={c.id} stage={(c.preStage ?? "TRIAGEM") as PreStage} canWrite={canWrite} />
                  {canWrite ? <PromoteToJudicialForm caseId={c.id} defaults={{ court: c.court ?? "", courtUnit: c.courtUnit ?? "", courtState: c.courtState ?? "" }} /> : null}
                </CardBody>
              </Card>
            ) : null}
            {c.judicializedAt || c.lead ? (
              <Card>
                <CardHeader title="Origem" />
                <CardBody className="space-y-1 text-sm">
                  {c.lead ? <p>Veio do CRM: {can(ctx, "crm:read") ? <Link href={`/crm/${c.lead.id}`} className="underline">{c.lead.name}</Link> : c.lead.name}</p> : null}
                  {c.judicializedAt ? <p className="text-xs text-muted">Pré-processual convertido em processo judicial em {formatDate(c.judicializedAt, tz)}.</p> : null}
                </CardBody>
              </Card>
            ) : null}
            <Card>
              <CardHeader title="Situação" />
              <CardBody className="space-y-2">
                <StatusControl caseId={c.id} status={c.status} canWrite={canWrite} />
                <p className="text-xs text-muted">Cada alteração é registrada na linha do tempo e na auditoria.</p>
                {canWrite ? <AcervoButton caseId={c.id} inAcervo={c.archivedAt !== null} /> : null}
              </CardBody>
            </Card>
            <CustomValuesCard
              caseId={c.id}
              canWrite={canWrite}
              defs={customDefs.map((d) => ({ key: d.key, label: d.label, type: d.type, options: d.options }))}
              values={(c.customFields ?? {}) as Record<string, string>}
            />
            {canWrite ? (
              <Card>
                <CardHeader title="Portal do cliente" description="Compartilha só o resumo do processo e os documentos que você marcar, com os clientes vinculados a ele." />
                <CardBody className="space-y-2">
                  <p className="text-xs">{c.sharedWithPortal ? "Compartilhado com o portal." : "Não compartilhado."}</p>
                  <CaseShareToggle caseId={c.id} shared={c.sharedWithPortal} />
                </CardBody>
              </Card>
            ) : null}
            {c.number ? <JurimetryCard caseId={c.id} unit={c.courtUnit} defaultTheme={(c.subject ?? "").split(/[;,\n]/)[0]!.trim().slice(0, 60)} /> : null}
            <Card>
              <CardHeader title="Responsável" />
              <CardBody className="text-sm">{responsible ? responsible.user.name : <span className="text-muted">Não definido</span>}</CardBody>
            </Card>
            <Card>
              <CardHeader title="Registro" />
              <CardBody className="space-y-1 text-xs text-muted">
                <p>Cadastrado em {formatDate(c.createdAt, tz)}</p>
                <p>Atualizado em {formatDate(c.updatedAt, tz)}</p>
              </CardBody>
            </Card>
            {can(ctx, "cases:delete") ? <ArchiveCaseButton caseId={c.id} /> : null}
          </div>
        </div>
      ) : null}

      {tab === "resumo" && can(ctx, "whatsapp:read") ? (
        <section className="mt-5 space-y-2" aria-labelledby="case-chat-heading">
          <div>
            <h2 id="case-chat-heading" className="text-lg font-semibold">Chat do processo</h2>
            <p className="text-sm text-muted">Acompanhe e responda às conversas vinculadas sem sair desta visão geral.</p>
          </div>
          <CaseChatPanel ctx={ctx} caseId={c.id} selectedConversationId={sp.conversa} />
        </section>
      ) : null}

      {tab === "notas" && caseNotes ? (
        <CaseNotesPanel
          caseId={c.id}
          canWrite={canWrite}
          tz={tz}
          notes={caseNotes.map((n) => ({ id: n.id, title: n.title, body: n.body, pinned: n.pinned, authorName: n.authorName, createdAt: n.createdAt.toISOString(), bulk: n.bulkId !== null, attachments: n.attachments }))}
          events={noteHistory.map((e) => ({ id: e.id, kind: e.kind, detail: e.detail, previous: e.previous, userName: e.userName, createdAt: e.createdAt.toISOString() }))}
        />
      ) : null}

      {tab === "atividades" && canDeadlines ? (
        <Card className="mb-4">
          <CardHeader
            title="Prazos do processo"
            description="Prazos em rascunho ainda precisam de validação humana."
            action={can(ctx, "deadlines:write") ? <Link href={`/prazos/novo?processo=${c.id}`} className={buttonVariants({ size: "sm" })}>Novo prazo</Link> : undefined}
          />
          <CardBody>
            {caseDeadlines && caseDeadlines.items.length > 0 ? (
              <ul className="divide-y divide-border">
                {caseDeadlines.items.map((d) => {
                  const due = dateToYmd(d.dueDate);
                  const st = deadlineDue(due, d.status, tz);
                  return (
                    <li key={d.id} className="flex flex-wrap items-center gap-2 py-2 text-sm">
                      <Badge tone={DUE_BADGE[st.state]}>{formatYmd(due)}</Badge>
                      <Link href={`/prazos/${d.id}`} className="font-medium hover:underline">{d.title}</Link>
                      <Badge tone={STATUS_TONE[d.status]}>{DEADLINE_STATUS_LABEL[d.status]}</Badge>
                      {dueText(st.state, st.days) ? <span className="text-xs text-muted">{dueText(st.state, st.days)}</span> : null}
                    </li>
                  );
                })}
              </ul>
            ) : (
              <p className="text-sm text-muted">Nenhum prazo cadastrado para este processo.</p>
            )}
          </CardBody>
        </Card>
      ) : null}

      {tab === "atividades" && canTasks && can(ctx, "tasks:write") ? (
        <div className="mb-4">
          <RunPackageCard
            caseId={c.id}
            packages={(await listPackages(ctx, { onlyActive: true })).map((p) => ({ id: p.id, name: p.name, steps: p.steps.map((st) => ({ id: st.id, title: st.title, ask: st.ask ?? "" })) }))}
            boards={(await listBoards(ctx)).map((b) => ({ id: b.id, name: b.name }))}
            today={todayYmd(ctx.timezone)}
            history={(await listRunsForCase(ctx, c.id)).map((r) => ({ id: r.id, name: r.name, taskCount: r.taskCount, when: formatDateTime(r.createdAt) }))}
          />
        </div>
      ) : null}

      {tab === "atividades" && canTasks ? (
        <Card>
          <CardHeader
            title="Tarefas do processo"
            action={can(ctx, "tasks:write") ? <Link href={`/tarefas/nova?processo=${c.id}`} className={buttonVariants({ size: "sm" })}>Nova tarefa</Link> : undefined}
          />
          <CardBody>
            {caseTasks && caseTasks.items.length > 0 ? (
              <ul className="divide-y divide-border">
                {caseTasks.items.map((t) => (
                  <li key={t.id} className="flex flex-wrap items-center gap-2 py-2 text-sm">
                    <Link href={`/tarefas/${t.id}`} className="font-medium hover:underline">{t.title}</Link>
                    <Badge>{TASK_STATUS_LABEL[t.status]}</Badge>
                    {t.dueDate ? <span className="text-xs text-muted">{formatYmd(dateToYmd(t.dueDate))}</span> : null}
                    {t.assigneeName ? <span className="text-xs text-muted">· {t.assigneeName}</span> : null}
                  </li>
                ))}
              </ul>
            ) : (
              <p className="text-sm text-muted">Nenhuma tarefa vinculada a este processo.</p>
            )}
          </CardBody>
        </Card>
      ) : null}

      {tab === "intimacoes" && canNotices ? (
        <Card>
          <CardHeader title="Intimações do processo" description="As comunicações ficam ligadas a este processo e podem gerar tarefas do FUNC." />
          <CardBody className="space-y-3">
            {caseNotices && caseNotices.length > 0 ? (
              <ul className="divide-y divide-border">
                {caseNotices.map((n) => (
                  <li key={n.id} className="space-y-2 py-3">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-medium">{n.title}</span>
                      <Badge>{NOTICE_KIND_LABEL[n.kind]}</Badge>
                      <Badge tone={n.status === "PROCESSED" ? "success" : "warning"}>{NOTICE_STATUS_LABEL[n.status]}</Badge>
                    </div>
                    <p className="text-xs text-muted">
                      {[n.sourceSystem ?? n.source, n.court, n.publishedAt ? `Disponibilizada ${formatDate(n.publishedAt, tz)}` : null, `Recebida ${formatDateTime(n.receivedAt, tz)}`].filter(Boolean).join(" · ")}
                    </p>
                    <details className="rounded-md border border-border bg-surface-2 px-3 py-2">
                      <summary className="cursor-pointer text-sm text-primary-text">Ler comunicação</summary>
                      <p className="mt-2 whitespace-pre-wrap text-sm">{n.content}{n.contentTruncated ? "\n\n[Texto exibido parcialmente]" : ""}</p>
                    </details>
                    <div className="flex flex-wrap gap-2">
                      {can(ctx, "tasks:write") ? <Link href={`/tarefas/nova?intimacao=${n.id}${n.sourceSystem === "LEGALMAIL" ? "&origem=func" : ""}`} className={buttonVariants({ size: "sm", variant: "secondary" })}>Criar tarefa no FUNC</Link> : null}
                      {canDocs ? <Link href={`/processos/${c.id}?aba=documentos`} className={buttonVariants({ size: "sm", variant: "ghost" })}>Ver documentos do processo</Link> : null}
                    </div>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="text-sm text-muted">Nenhuma intimação vinculada a este processo.</p>
            )}
            {caseNotices && caseNotices.length === 50 ? <p className="text-xs text-muted">Exibindo as 50 comunicações mais recentes deste processo.</p> : null}
          </CardBody>
        </Card>
      ) : null}

      {tab === "publicacoes" && publicNotices ? (
        <Card>
          <CardHeader title="Publicações públicas" description="Capturadas do DJEN. O DataJud aparece na linha do tempo. Esta área não consulta sessões privadas dos tribunais." />
          <CardBody>
            {publicNotices.length ? <ul className="divide-y divide-border">{publicNotices.map((notice) => (
              <li key={notice.id} className="space-y-2 py-3 first:pt-0 last:pb-0">
                <div className="flex flex-wrap items-center gap-2"><span className="font-medium">{notice.title}</span><Badge tone="info">{NOTICE_KIND_LABEL[notice.kind]}</Badge></div>
                <p className="text-xs text-muted">{[notice.court, notice.caseNumber ? `Processo ${notice.caseNumber}` : null, notice.publishedAt ? `Publicada ${formatDate(notice.publishedAt, tz)}` : null, `Capturada ${formatDateTime(notice.receivedAt, tz)}`].filter(Boolean).join(" · ")}</p>
                <details className="rounded-md border border-border bg-surface-2 px-3 py-2"><summary className="cursor-pointer text-sm text-primary-text">Ler publicação</summary><p className="mt-2 whitespace-pre-wrap text-sm">{notice.content}{notice.contentTruncated ? "\n\n[Texto exibido parcialmente]" : ""}</p></details>
              </li>
            ))}</ul> : <p className="text-sm text-muted">Nenhuma publicação do DJEN vinculada a este processo.</p>}
            {publicNotices.length === 100 ? <p className="mt-3 text-xs text-muted">Exibindo as 100 publicações mais recentes.</p> : null}
          </CardBody>
        </Card>
      ) : null}

      {tab === "partes" ? (
        <PartiesPanel
          caseId={c.id}
          canWrite={canWrite}
          parties={c.parties.map((p) => ({
            id: p.id,
            role: p.role,
            name: p.name,
            document: p.document,
            lawyerName: p.lawyerName,
            isOurClient: p.isOurClient,
            clientId: p.client && !p.client.deletedAt ? p.client.id : null,
            clientName: p.client?.name ?? null,
          }))}
        />
      ) : null}

      {tab === "andamentos" ? <Timeline caseId={c.id} ctx={ctx} tz={tz} source={sp.fonte} limit={Number(sp.limite) || CASE_EVENTS_PAGE} canWrite={canWrite} orgName={organization.name} /> : null}

      {tab === "documentos" && canDocs ? (
        <LinkedDocumentsCard
          caseId={c.id}
          canWrite={can(ctx, "documents:write")}
          rows={(await listLinkedDocuments(ctx, { caseId: c.id })).map((d) => ({ id: d.id, name: d.name, url: d.url, kind: d.kind, source: d.source, when: formatDateTime(d.originalAt ?? d.createdAt) }))}
        />
      ) : null}

      {tab === "documentos" && canDocs ? <SignaturesPanel ctx={ctx} caseId={c.id} caseLabel={c.number ?? c.title} /> : null}

      {tab === "documentos" ? (
        <DocumentsPanel
          owner={{ caseId: c.id }}
          canWrite={can(ctx, "documents:write")}
          timezone={tz}
          revalidate={`/processos/${c.id}`}
          documents={(await listDocuments(ctx, { caseId: c.id })).map((d) => ({ id: d.id, name: d.name, mimeType: d.mimeType, sizeBytes: d.sizeBytes, createdAt: d.createdAt.toISOString(), currentVersion: d.currentVersion }))}
        />
      ) : null}

      {casePetitions ? (
        <Card>
          <CardHeader
            title="Petições"
            description="Fluxo de revisão e aprovação. O envio é apenas simulado (demonstração)."
            action={can(ctx, "petitions:write") ? <Link href={`/peticoes/nova?processo=${c.id}`} className={buttonVariants({ variant: "secondary", size: "sm" })}>Nova petição</Link> : undefined}
          />
          <CardBody>
            {casePetitions.items.map((p) => (
              <div key={p.id} className="flex items-center justify-between gap-2 border-b border-border py-2 last:border-0">
                <Link href={`/peticoes/${p.id}`} className="text-sm text-primary-text hover:underline">{p.title}</Link>
                <Badge tone={PETITION_STATUS_TONE[p.status as PetitionStatusKey]}>{PETITION_STATUS_LABEL[p.status as PetitionStatusKey]}</Badge>
              </div>
            ))}
            {casePetitions.items.length === 0 ? <p className="text-sm text-muted">Nenhuma petição para este processo.</p> : null}
          </CardBody>
        </Card>
      ) : null}


      {tab === "honorarios" && feesData ? (
        <div className="space-y-4">
          <Card>
            <CardHeader title="Honorários do processo" description={`Contratado em valor fixo: ${formatMoneyBR(feesData.contractedFixed)}. Lançado no financeiro: ${formatMoneyBR(feesData.finance.receivable.total)} (recebido ${formatMoneyBR(feesData.finance.receivable.paid)}, a receber ${formatMoneyBR(feesData.finance.receivable.remaining)}).`} />
            <CardBody>
              {feesData.fees.length === 0 ? <p className="text-sm text-muted">Nenhum honorário registrado.</p> : null}
              <ul className="divide-y divide-border">
                {feesData.fees.map((f) => (
                  <li key={f.id} className="flex flex-wrap items-center justify-between gap-2 py-2 text-sm">
                    <div><Badge>{FEE_KIND_LABEL[f.kind as keyof typeof FEE_KIND_LABEL] ?? f.kind}</Badge> <span className="ml-1 font-medium">{f.description}</span>{f.notes ? <p className="text-xs text-muted">{f.notes}</p> : null}</div>
                    <div className="flex items-center gap-3"><span className="tabular-nums">{f.amount ? formatMoneyBR(f.amount) : ""}{f.amount && f.percent ? " + " : ""}{f.percent ? `${f.percent}%` : ""}</span>{canWrite && can(ctx, "finance:write") ? <RemoveFee caseId={c.id} id={f.id} /> : null}</div>
                  </li>
                ))}
              </ul>
              <p className="mt-3 text-xs text-muted">Os valores a receber e as parcelas ficam em <Link className="text-primary-text hover:underline" href={`/financeiro/lancamentos?processo=${c.id}`}>Financeiro › Lançamentos</Link>.</p>
            </CardBody>
          </Card>
          {caseReceivables ? (
            <Card>
              <CardHeader title="A receber deste processo" description="Lançamentos em aberto ligados a este processo. Cobrar no Pix gera o QR Code e o Copia e Cola na conta Itaú do escritório." />
              <CardBody>
                {caseReceivables.items.length === 0 ? <p className="text-sm text-muted">Nenhum lançamento a receber em aberto.</p> : null}
                <ul className="divide-y divide-border">
                  {caseReceivables.items.map((e) => (
                    <li key={e.id} className="flex flex-wrap items-center justify-between gap-2 py-2 text-sm" data-testid="case-receivable">
                      <div className="min-w-0">
                        <Link href={`/financeiro/lancamentos/${e.id}`} className="font-medium text-primary-text hover:underline">{e.description}</Link>
                        <p className="text-xs text-muted">vence {formatYmd(dateToYmd(e.dueDate))}{e.clientName ? ` · ${e.clientName}` : ""}</p>
                      </div>
                      <div className="flex items-center gap-3">
                        <span className="tabular-nums">{formatMoneyBR(e.amount.toString())}</span>
                        {casePix[e.id] ? <QuickPixButton entryId={e.id} openPix={casePix[e.id]!.openPix} /> : null}
                      </div>
                    </li>
                  ))}
                </ul>
                {caseReceivables.total > caseReceivables.items.length ? <p className="mt-2 text-xs text-muted">Mostrando {caseReceivables.items.length} de {caseReceivables.total}. <Link className="text-primary-text hover:underline" href={`/financeiro/lancamentos?processo=${c.id}`}>Ver todos</Link></p> : null}
              </CardBody>
            </Card>
          ) : null}
          {canWrite && can(ctx, "finance:write") ? (
            <Card><CardHeader title="Registrar honorário" /><CardBody><FeeForm caseId={c.id} /></CardBody></Card>
          ) : null}
        </div>
      ) : null}

      {tab === "recursos" && appealsData && linksData ? (
        <div className="space-y-4">
          <Card>
            <CardHeader title="Recursos por grau" />
            <CardBody>
              {appealsData.length === 0 ? <p className="text-sm text-muted">Nenhum recurso registrado.</p> : null}
              <ul className="divide-y divide-border">
                {appealsData.map((a) => (
                  <li key={a.id} className="space-y-2 py-2 text-sm">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div><Badge>{DEGREE_LABEL[a.degree as keyof typeof DEGREE_LABEL] ?? a.degree}</Badge> <span className="ml-1 font-medium">{a.appealType}</span>{a.number ? ` · ${a.number}` : ""}{a.court ? ` · ${a.court}` : ""}</div>
                      <Badge tone={a.status === "PENDENTE" ? "warning" : a.status === "PROVIDO" || a.status === "PARCIAL" ? "success" : "neutral"}>{APPEAL_STATUS_LABEL[a.status as keyof typeof APPEAL_STATUS_LABEL] ?? a.status}</Badge>
                    </div>
                    <p className="text-xs text-muted">{a.filedOn ? `Interposto em ${formatYmd(a.filedOn)}` : "Sem data de interposição"}{a.judgedOn ? ` · julgado em ${formatYmd(a.judgedOn)}` : ""}{a.notes ? ` · ${a.notes}` : ""}</p>
                    {canWrite ? <div className="flex gap-2"><EditableAppeal caseId={c.id} row={{ id: a.id, degree: a.degree, appealType: a.appealType, number: a.number ?? "", court: a.court ?? "", filedOn: a.filedOn ?? "", status: a.status, judgedOn: a.judgedOn ?? "", notes: a.notes ?? "" }} /><RemoveAppeal caseId={c.id} id={a.id} /></div> : null}
                  </li>
                ))}
              </ul>
            </CardBody>
          </Card>
          {canWrite ? <Card><CardHeader title="Adicionar recurso" /><CardBody><AppealForm caseId={c.id} /></CardBody></Card> : null}

          <Card>
            <CardHeader title="Apensos e processos relacionados" description="O vínculo vale nos dois sentidos. Processos sigilosos que você não pode ver não aparecem." />
            <CardBody>
              {linksData.length === 0 ? <p className="text-sm text-muted">Nenhum processo vinculado.</p> : null}
              <ul className="divide-y divide-border">
                {linksData.map((l) => (
                  <li key={l.id} className="flex flex-wrap items-center justify-between gap-2 py-2 text-sm">
                    <div><Badge>{l.role}</Badge> <Link className="ml-1 font-medium text-primary-text hover:underline" href={`/processos/${l.other.id}`}>{l.other.title}</Link>{l.other.number ? ` · ${formatCnj(l.other.number)}` : ""}{l.notes ? <p className="text-xs text-muted">{l.notes}</p> : null}</div>
                    {canWrite ? <RemoveLink caseId={c.id} id={l.id} /> : null}
                  </li>
                ))}
              </ul>
              {canWrite ? <div className="mt-4 border-t border-border pt-4"><LinkForm caseId={c.id} options={linkOptions.map((o) => ({ id: o.id, label: `${o.title}${o.number ? ` (${formatCnj(o.number)})` : ""}` }))} /></div> : null}
            </CardBody>
          </Card>
        </div>
      ) : null}

      {tab === "portal" ? (
        <Card>
          <CardHeader title="Andamentos em linguagem simples" description="O cliente só vê o que uma pessoa da equipe aprovar." />
          <CardBody><PlainUpdatesPanel caseId={c.id} shared={c.sharedWithPortal} canWrite={can(ctx, "cases:write")} rows={portalUpdates.map((u) => ({ id: u.id, originalText: u.originalText, plainText: u.plainText, status: u.status }))} /></CardBody>
        </Card>
      ) : null}

      {tab === "valores" && valuation ? (
        <div className="space-y-4">
          <Card>
            <CardHeader title="Cálculos do processo" description="Atrasados, débitos, verbas e prazos calculados e salvos neste processo. Ferramenta de apoio." />
            <CardBody>
              {caseCalcs.length === 0 ? <p className="text-sm text-muted">Nenhum cálculo salvo neste processo.</p> : (
                <ul className="mb-3 divide-y divide-border">
                  {caseCalcs.map((x) => (
                    <li key={x.id} className="flex flex-wrap justify-between gap-2 py-2 text-sm">
                      <Link href={`/calculos/${x.id}`} className="font-medium hover:underline">{x.title}</Link>
                      <span className="text-xs text-muted">{x.kind !== "PRAZO" ? formatMoneyBR(x.total) : "prazo"} · {x.createdAt.toLocaleDateString("pt-BR")}</span>
                    </li>
                  ))}
                </ul>
              )}
              {can(ctx, "cases:write") ? (
                <div className="flex flex-wrap gap-2">
                  {enabledCalcKinds().map((k) => <Link key={k} href={`/calculos/novo?tipo=${k}&processo=${c.id}`} className={buttonVariants({ variant: "secondary", size: "sm" })}>{CALC_KIND_LABEL[k]}</Link>)}
                </div>
              ) : null}
            </CardBody>
          </Card>
          <Card>
            <CardHeader title="Valor da causa e provisão corrigidos" description={`Correção monetária até ${formatYmd(valuation.today)}${valuation.index ? ` pelo ${INDEX_LABEL[valuation.index as keyof typeof INDEX_LABEL]}` : ""}. Estimativa de apoio: usa os índices mensais cadastrados e NÃO substitui o cálculo oficial do juízo.`} />
            <CardBody>
              <dl className="grid gap-4 sm:grid-cols-2">
                {([["Valor da causa", valuation.claim], ["Provisão", valuation.provision]] as const).map(([label, p]) => (
                  <div key={label}>
                    <dt className="text-xs text-muted">{label}</dt>
                    <dd className="mt-0.5 text-sm">
                      {!p ? <span className="text-muted">Não informado</span> : (
                        <>
                          <p>Original: <span className="tabular-nums">{formatMoneyBR(p.original)}</span> <span className="text-xs text-muted">(base {formatYmd(p.baseDate)})</span></p>
                          {p.result.ok ? <p className="font-medium">Corrigido: <span className="tabular-nums" data-testid={`corrected-${label}`}>{formatMoneyBR(p.result.corrected)}</span> <span className="text-xs font-normal text-muted">fator {p.result.factor} · {p.result.months} meses</span></p>
                            : "reason" in p.result ? <p className="text-warning">{p.result.reason}</p>
                            : <p className="text-warning">Falta o índice de {p.result.missing.length} {p.result.missing.length === 1 ? "mês" : "meses"} ({p.result.missing.slice(0, 6).join(", ")}{p.result.missing.length > 6 ? "…" : ""}). Atualize os índices ou lance-os manualmente abaixo.</p>}
                        </>
                      )}
                    </dd>
                  </div>
                ))}
              </dl>
            </CardBody>
          </Card>
          {canWrite ? (
            <Card>
              <CardHeader title="Definir provisão e índice" />
              <CardBody>
                <ValuationForm caseId={c.id} indexes={INDEX_SERIES.map((i) => ({ value: i, label: INDEX_LABEL[i] }))} initial={{ claimBaseDate: valuation.claimBaseDate ?? "", provisionValue: valuation.provision?.original.replace(".", ",") ?? "", provisionBaseDate: valuation.provisionBaseDate ?? "", correctionIndex: valuation.index ?? "" }} />
              </CardBody>
            </Card>
          ) : null}
          <Card>
            <CardHeader title="Índices disponíveis" description={coverage.map((x) => `${x.series}: ${x.months} meses${x.last ? ` (até ${x.last})` : ""}`).join(" · ")} />
            <CardBody><IndexTools caseId={c.id} canManage={can(ctx, "organization:manage")} canFinance={can(ctx, "finance:manage")} series={INDEX_SERIES.map((i) => ({ value: i, label: INDEX_LABEL[i] }))} /></CardBody>
          </Card>
        </div>
      ) : null}

      {tab === "historico" || tab === "andamentos" ? (
        <div className="mb-3 flex flex-wrap items-center gap-1.5" role="group" aria-label="Visão do histórico">
          {[{ key: "historico", label: "Tudo" }, { key: "andamentos", label: "Movimentações do tribunal" }].map((v) => (
            <Link key={v.key} href={`/processos/${c.id}?aba=${v.key}`} aria-current={tab === v.key ? "true" : undefined} className={`rounded-full border px-3 py-1 text-sm ${tab === v.key ? "border-primary bg-info-bg text-primary-text" : "border-border text-muted hover:text-fg"}`}>{v.label}</Link>
          ))}
        </div>
      ) : null}

      {tab === "historico" && history ? (
        <Card>
          <CardHeader title="Histórico" description="Tudo o que aconteceu no processo, do mais recente ao mais antigo: andamentos, tarefas, prazos, petições, documentos e anotações. Documentos abrem no painel à direita." />
          {canWrite ? (
            <div className="px-4 pb-1 sm:px-5">
              <details className="rounded-lg border border-border bg-surface-2 px-3 py-2">
                <summary className="cursor-pointer text-sm font-medium text-primary-text">+ Nova anotação</summary>
                <div className="pt-3"><NoteForm caseId={c.id} /></div>
              </details>
            </div>
          ) : null}
          <CardBody>
            <ConsolidatedHistoryPanel items={history} timezone={tz} />
          </CardBody>
        </Card>
      ) : null}

      {tab === "equipe" ? (
        <MembersPanel
          caseId={c.id}
          canWrite={canWrite}
          confidential={c.confidential}
          members={c.members.map((m) => ({ userId: m.userId, name: m.user.name, email: m.user.email, role: m.role }))}
          candidates={await listAssignableMembers(ctx)}
        />
      ) : null}
    </div>
  );
}

async function Timeline({ caseId, ctx, tz, source, limit, canWrite, orgName }: { caseId: string; ctx: Parameters<typeof listCaseEvents>[0]; tz: string; source?: string; limit: number; canWrite: boolean; orgName: string }) {
  const filter = source === "IMPORTED" || source === "INTERNAL" || source === "AUTOMATIC" ? source : undefined;
  const [events, totalEvents] = await Promise.all([listCaseEvents(ctx, caseId, filter, limit), countCaseEvents(ctx, caseId, filter)]);
  const fonteQs = filter ? `&fonte=${filter}` : "";
  const nextLimit = Math.min(Math.max(limit, CASE_EVENTS_PAGE) + CASE_EVENTS_PAGE, CASE_EVENTS_MAX);
  const instances = await instancesForEvents(ctx, caseId, events);
  const targets = can(ctx, "whatsapp:read") ? await caseMessageTargets(ctx, caseId, orgName) : [];
  const filters = [
    { key: undefined, label: "Tudo" },
    { key: "INTERNAL", label: "Registros internos" },
    { key: "AUTOMATIC", label: "Automáticos" },
    { key: "IMPORTED", label: "Importados do tribunal" },
  ] as const;
  return (
    <div className="space-y-4">
      {canWrite ? (
        <Card id="nova-anotacao">
          <CardHeader title="Nova anotação" description="Registro interno do escritório, identificado como tal na linha do tempo." />
          <CardBody>
            <NoteForm caseId={caseId} />
          </CardBody>
        </Card>
      ) : null}
      <Card>
        <CardHeader title="Linha do tempo" description="Eventos e documentos vinculados, organizados como uma árvore. Abra um evento para visualizar os arquivos capturados." />
        <CardBody>
          <div className="mb-4 flex flex-wrap gap-1.5" role="group" aria-label="Filtrar por origem">
            {filters.map((f) => (
              <Link
                key={f.label}
                href={`/processos/${caseId}?aba=andamentos${f.key ? `&fonte=${f.key}` : ""}`}
                aria-current={filter === f.key ? "true" : undefined}
                className={`rounded-full border px-2.5 py-1 text-xs ${filter === f.key ? "border-primary bg-info-bg text-primary-text" : "border-border text-muted hover:text-fg"}`}
              >
                {f.label}
              </Link>
            ))}
          </div>
          <TimelineTree
            timezone={tz}
            events={events.map((event) => ({ ...event, occurredAt: event.occurredAt.toISOString(), instance: instances.get(event.id) ?? "Instância não informada" }))}
            instanceOrder={[...INSTANCE_ORDER]}
            caseId={caseId}
            canWrite={canWrite}
            clientTargets={targets}
          />
          {totalEvents > 0 ? (
            <p className="mt-3 text-xs text-muted" data-testid="timeline-count">
              Mostrando {events.length.toLocaleString("pt-BR")} de {totalEvents.toLocaleString("pt-BR")} movimentações (as mais recentes primeiro).
              {events.length < totalEvents && events.length < CASE_EVENTS_MAX ? (
                <> <Link className="font-medium text-primary-text hover:underline" data-testid="timeline-more" href={`/processos/${caseId}?aba=andamentos${fonteQs}&limite=${nextLimit}`}>Mostrar mais antigas</Link></>
              ) : null}
              {events.length < totalEvents && events.length >= CASE_EVENTS_MAX ? <> Este é o máximo exibido de uma vez; filtre por origem para ver as demais.</> : null}
            </p>
          ) : null}
        </CardBody>
      </Card>
    </div>
  );
}
