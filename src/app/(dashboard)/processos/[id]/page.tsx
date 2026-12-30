import { cn } from "@/lib/utils";
import { BOX_AVAILABLE } from "@/lib/box-retirement";
import { CASE_NATURE_LABEL, type PreStage } from "@/modules/cases/schemas";
import { PreStageControl, PromoteToJudicialForm } from "@/modules/cases/pre-case-ui";
import * as React from "react";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { Lock, TriangleAlert } from "lucide-react";
import { AccessDenied } from "@/components/layout/access-denied";
import { PageHeader } from "@/components/layout/page-header";
import { RecordBackLink } from "@/components/layout/record-back-link";
import { Badge } from "@/components/ui/badge";
import { buttonVariants } from "@/components/ui/button";
import { Card, CardBody, CardHeader } from "@/components/ui/card";
import { LimitationCard } from "@/modules/limitation/card";
import { CaseSectionsNav } from "@/modules/cases/case-sections-nav";
import { CaseIntakePanel } from "@/modules/case-intake/panel";
import { formatDate, formatDateTime } from "@/lib/dates/format";
import { formatPhone } from "@/lib/format/phone";
import { NotFoundError } from "@/lib/permissions/check";
import { formatCnj, CNJ_SEGMENTS, isValidCnj, parseCnj } from "@/lib/validation/br-documents";
import { uuidSchema } from "@/lib/validation/common";
import { formatMoneyBR } from "@/lib/validation/money";
import { ArchiveCaseButton, MembersPanel, NoteForm, PartiesPanel } from "@/modules/cases/case-panels";
import { CASE_STATUS_LABEL } from "@/modules/cases/schemas";
import { CaseShareToggle } from "@/modules/portal/share-toggle";
import { listPetitions } from "@/server/services/petition.service";
import { PETITION_STATUS_LABEL, PETITION_STATUS_TONE, type PetitionStatusKey } from "@/modules/petitions/schemas";
import { NOTICE_KIND_LABEL, NOTICE_STATUS_LABEL } from "@/modules/inbox/schemas";
import { LegalMailHistoryButton } from "@/modules/legalmail/history-button";
import { canReadLegalMailInFunc, canSyncLegalMailHistory } from "@/server/legalmail-access";
import { listCaseNoticesForFunc } from "@/server/services/notice.service";
import { formatYmd } from "@/lib/dates/ymd";
import { CaseNotesPanel, CustomValuesCard } from "@/modules/cases/extras-ui";
import { listCaseNotes, listNoteHistory } from "@/server/services/case-note.service";
import { listCustomFields } from "@/server/services/custom-field.service";
import { DocumentsPanel } from "@/modules/documents/documents-panel";
import { can } from "@/server/context";
import { MniAutosButton, MniConsultButton } from "@/modules/mni/mni-ui";
import { connectionForCase } from "@/server/services/mni.service";
import { CourtUpdatePanel } from "@/modules/cases/datajud-button";
import { datajudCaseState, datajudStatus } from "@/server/services/datajud.service";
import { CASE_EVENTS_MAX, CASE_EVENTS_PAGE, countCaseEvents, getCase, listAssignableMembers, listCaseEvents } from "@/server/services/case.service";
import { listDocuments } from "@/server/services/document.service";
import { CaseStandingCard } from "@/modules/cases/case-standing";
import { caseMessageTargets } from "@/server/services/chat-send.service";
import { todayYmd } from "@/lib/dates/ymd";
import { APPEAL_STATUS_LABEL, DEGREE_LABEL } from "@/modules/cases/case-extras-schemas";
import { AppealForm, EditableAppeal, IndexTools, LinkForm, RemoveAppeal, RemoveLink, ValuationForm } from "@/modules/cases/more-ui";
import { INDEX_LABEL, INDEX_SERIES } from "@/lib/finance/correction";
import { consolidatedHistory, getValuation, listAppeals, listCaseFees, listCaseLinks } from "@/server/services/case-extras.service";
import { indexCoverage } from "@/server/services/monetary-index.service";
import { LinkedDocumentsCard } from "@/modules/documents/linked-ui";
import { SignaturesPanel } from "@/modules/signatures/signatures-panel";
import { listLinkedDocuments } from "@/server/services/linked-document.service";
import { countPendingPublicNoticesForCase, listPublicDjenNoticesForCase } from "@/server/services/public-judicial.service";
import { PlainUpdatesPanel } from "@/modules/portal/plus-ui";
import { listPortalUpdatesForCase } from "@/server/services/portal-plus.service";
import { listCalculations } from "@/server/services/calculation.service";
import { CALC_KIND_LABEL, enabledCalcKinds } from "@/modules/calculos/schemas";
import { requireTenant } from "@/server/session";
import { SettlementPanel } from "@/modules/settlements/panel";
import { listTaskLabels } from "@/server/services/task-extras.service";
import { CaseNewActivity, CasePendingCard } from "@/modules/cases/case-activities";
import { getClient } from "@/server/services/client.service";
import { NewActivityDialog } from "@/modules/agenda/new-activity-dialog";
import { listActiveMembers } from "@/server/services/members";
import { TimelineTree } from "@/modules/cases/timeline-tree";
import { cachedInterpretation, movementAiAvailability } from "@/server/services/movement-ai.service";
import { ConsolidatedHistoryPanel } from "@/modules/cases/consolidated-history-panel";
import { FullTimelineButton } from "@/modules/cases/full-timeline-drawer";
import { CaseChatPanel } from "@/modules/whatsapp/case-chat-panel";
import { CaseCourtMenu, CourtLinkBadge } from "@/modules/cases/case-court-menu";
import { courtLinkState } from "@/modules/cases/court-link";
import { CaseCoverageLine } from "@/modules/court-catalog/coverage-panel";
import { caseCoverage } from "@/server/services/court-linkage.service";
import { instancesForEvents } from "@/server/services/case-monitoring.service";
import { recordMetadata } from "@/server/record-metadata";

export function generateMetadata({ params }: { params: Promise<{ id: string }> }) {
  return recordMetadata("Processo", params, async (ctx, id) => (await getCase(ctx, id)).title);
}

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
  searchParams: Promise<{ aba?: string; conversa?: string; limite?: string; nota?: string }>;
}) {
  const { ctx, organization } = await requireTenant();
  if (!can(ctx, "cases:read")) return <AccessDenied />;
  const parsed = uuidSchema.safeParse((await params).id);
  if (!parsed.success) notFound();
  const c = await getCase(ctx, parsed.data).catch((e) => (e instanceof NotFoundError ? null : Promise.reject(e)));
  if (!c) notFound();

  const canWrite = can(ctx, "cases:write");
  const dj = c.number && !c.confidential ? await datajudStatus(ctx) : null;
  const datajudState = dj?.keyConfigured && dj.orgEnabled ? await datajudCaseState(ctx, c.id) : null;
  const mni = BOX_AVAILABLE && canWrite && c.number && !c.confidential ? await connectionForCase(ctx, c.id).catch(() => null) : null;
  const canDocs = can(ctx, "documents:read");
  const canSyncLegalMail = canWrite && Boolean(c.number && isValidCnj(c.number)) && await canSyncLegalMailHistory(ctx);
  const canNotices = can(ctx, "inbox:read") || await canReadLegalMailInFunc(ctx);
  const canPetitions = can(ctx, "petitions:read");
  // Notas novas vão no histórico; a aba só aparece onde já há algo escrito, para nada se perder (texto, anexos e histórico).
  const [caseNotes, noteHistory] = await Promise.all([listCaseNotes(ctx, c.id), listNoteHistory(ctx, c.id)]);
  const pendingPublications = await countPendingPublicNoticesForCase(ctx, c.id);
  const tabs = [
    { key: "resumo", label: "Resumo" },
    { key: "partes", label: "Partes", count: c.parties.length },
    { key: "historico", label: "Atividades e histórico" },
    { key: "andamentos", label: "Movimentações do tribunal" },
    ...(caseNotes.length || noteHistory.length ? [{ key: "notas", label: "Notas" }] : []),
    { key: "publicacoes", label: "Publicações", count: pendingPublications || undefined },
    ...(canNotices ? [{ key: "intimacoes", label: "Intimações" }] : []),
    ...(canDocs ? [{ key: "documentos", label: "Documentos" }] : []),
    ...(canPetitions ? [{ key: "peticoes", label: "Petições" }] : []),
    ...(can(ctx, "cases:write") ? [{ key: "portal", label: "Portal do cliente" }] : []),
    { key: "recursos", label: "Recursos e apensos" },
    { key: "valores", label: can(ctx, "finance:read") ? "Valores" : "Valores e cálculos" },
    { key: "equipe", label: "Equipe", count: c.members.length },
  ];
  const sp = await searchParams;
  // Os honorários saíram do processo para o Financeiro; links antigos continuam valendo.
  if (sp.aba === "honorarios" && can(ctx, "finance:read")) redirect(`/financeiro/honorarios?processo=${c.id}`);
  const watch = c.number && c.courtMonitoring && c.status !== "CLOSED" ? await caseCoverage(ctx, c.id).catch(() => null) : null;
  const courtLink = courtLinkState({ number: c.number, monitoring: c.courtMonitoring, covered: watch?.covered ?? null });
  // links antigos (?aba=atividades / prazos / tarefas) caem no bloco único
  const wanted = sp.aba === "atividades" || sp.aba === "prazos" || sp.aba === "tarefas" ? "historico" : sp.aba;
  const tab = tabs.some((t) => t.key === wanted) ? (wanted as string) : "resumo";
  const tz = organization.timezone;
  const tjspSync = canWrite && (/\bTJSP\b/i.test(c.court ?? "") || (c.number ?? "").replace(/\D/g, "").slice(13, 16) === "826");
  const cnj = c.number ? parseCnj(c.number) : null;
  const caseNotices = tab === "intimacoes" && canNotices ? await listCaseNoticesForFunc(ctx, c.id) : null;
  const publicNotices = tab === "publicacoes" ? await listPublicDjenNoticesForCase(ctx, c.id) : null;
  const casePetitions = tab === "peticoes" && canPetitions ? await listPetitions(ctx, { caseId: c.id }) : null;
  const customDefs = tab === "resumo" ? await listCustomFields(ctx) : [];
  const appealsData = tab === "recursos" ? await listAppeals(ctx, c.id) : null;
  const linksData = tab === "recursos" ? await listCaseLinks(ctx, c.id) : null;
  const valuation = tab === "valores" ? await getValuation(ctx, c.id) : null;
  const coverage = tab === "valores" ? await indexCoverage(ctx) : [];
  const caseCalcs = tab === "valores" ? await listCalculations(ctx, { caseId: c.id }) : [];
  const caseFees = tab === "valores" && can(ctx, "finance:read") ? await listCaseFees(ctx, c.id) : null;
  const portalUpdates = tab === "portal" ? await listPortalUpdatesForCase(ctx, c.id) : [];
  const history = tab === "historico" ? await consolidatedHistory(ctx, c.id) : null;
  // cadastro dos nossos clientes neste processo (só para quem pode ver clientes)
  const clientIds = tab === "resumo" && can(ctx, "clients:read") ? c.parties.filter((p) => p.isOurClient && p.client && !p.client.deletedAt).map((p) => p.client!.id) : [];
  const clientCards = await Promise.all(clientIds.map((id) => getClient(ctx, id)));
  const responsible = c.members.find((m) => m.role === "RESPONSIBLE");
  const noticeTask = tab === "intimacoes" && can(ctx, "tasks:write")
    ? { types: ["tarefa" as const], kase: { id: c.id, title: c.title, number: c.number }, client: c.parties.find((p) => p.isOurClient && p.client && !p.client.deletedAt)?.client ?? null, members: (await listActiveMembers(ctx)).map((m) => ({ id: m.id, name: m.name })), labels: can(ctx, "tasks:read") ? await listTaskLabels(ctx) : [], userId: ctx.userId, today: todayYmd(ctx.timezone) }
    : null;
  const ourClients = c.parties.filter((p) => p.isOurClient && p.client && !p.client.deletedAt);
  const createdBy = c.createdById ? (await listActiveMembers(ctx)).find((m) => m.id === c.createdById)?.name : undefined;

  return (
    <div className="mx-auto max-w-7xl">
      <RecordBackLink href="/processos">Processos</RecordBackLink>
      <PageHeader
        title={c.title}
        badge={<span data-testid="case-status"><Badge tone={TONE[c.status]}>{CASE_STATUS_LABEL[c.status]}</Badge></span>}
        description={c.number ? `Nº ${formatCnj(c.number)}` : c.legacyNumber ? `Nº ${c.legacyNumber}` : (CASE_NATURE_LABEL[c.nature as keyof typeof CASE_NATURE_LABEL] ?? "Caso")}
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <CaseNewActivity ctx={ctx} caseId={c.id} />
            {datajudState || tjspSync ? <CourtUpdatePanel caseId={c.id} initial={datajudState} eproc={tjspSync} canSync={canWrite} timeZone={organization.timezone} /> : null}
            <CaseCourtMenu caseId={c.id} monitoring={c.courtMonitoring} status={c.status} inAcervo={c.archivedAt !== null} canWrite={canWrite}>
              {BOX_AVAILABLE && canDocs ? <Link href={`/processos/${c.id}/autos`} className={buttonVariants({ variant: "ghost" })}>Autos digitais</Link> : null}
              {can(ctx, "ai:use") ? <Link href={`/ia?processo=${c.id}`} className={buttonVariants({ variant: "ghost" })}>Perguntar à IA</Link> : null}
              {can(ctx, "finance:read") ? <Link href={`/financeiro/honorarios?processo=${c.id}`} className={buttonVariants({ variant: "ghost" })}>Honorários</Link> : null}
              {canSyncLegalMail ? <LegalMailHistoryButton caseId={c.id} /> : null}
              {mni ? <MniConsultButton caseId={c.id} label={mni.label} /> : null}
              {mni && can(ctx, "documents:write") ? <MniAutosButton caseId={c.id} label={mni.label} /> : null}
              {courtLink === "linked" ? <p className="flex items-center gap-1 px-2 py-1 text-xs text-muted"><CourtLinkBadge monitoring />Vinculado ao tribunal</p> : null}
              {c.datajudSyncedAt && (c.datajudClass || c.datajudCourtUnit) ? <p className="px-2 py-1 text-xs text-muted">DataJud · {[c.datajudClass ? `Classe ${c.datajudClass}` : null, c.datajudCourtUnit].filter(Boolean).join(" · ")}</p> : null}
            </CaseCourtMenu>
            {c.confidential ? (
              <Badge tone="warning">
                <Lock className="mr-1 h-3 w-3" aria-hidden /> Sigiloso
              </Badge>
            ) : null}
            {c.archivedAt ? <Badge>Acervo</Badge> : null}
            {courtLink === "unlinked" ? <span className="inline-flex items-center gap-1 text-xs text-muted"><CourtLinkBadge monitoring={false} />Desvinculado do tribunal</span> : null}
            {courtLink === "uncovered" ? (
              <span className="inline-flex items-center gap-2" data-testid="court-uncovered">
                <Badge tone="warning"><TriangleAlert className="mr-1 h-3 w-3" aria-hidden /> Ninguém está acompanhando</Badge>
                {can(ctx, "integrations:manage") ? <Link href="/escritorio/juridico/fontes" className={buttonVariants({ variant: "secondary", size: "sm" })}>Resolver</Link> : null}
              </span>
            ) : null}
            {watch ? <div className="order-last basis-full"><CaseCoverageLine data={watch} /></div> : null}
          </div>
        }
      />
      {/* identificação do processo logo abaixo do título, como no Astrea */}
      <dl className="-mt-3 mb-5 space-y-1 text-sm" data-testid="case-facts">
        {[
          ["Cliente", ourClients.length ? ourClients.map((p, i) => <React.Fragment key={p.id}>{i ? ", " : null}{can(ctx, "clients:read") ? <Link href={`/clientes/${p.client!.id}`} className="hover:underline">{p.client!.name}</Link> : p.client!.name}</React.Fragment>) : null],
          ["Responsável", responsible?.user.name],
          ["Criado por", createdBy],
        ].map(([label, value]) => (
          <div key={label as string} className="flex gap-1.5">
            <dt className="text-muted">{label}:</dt>
            <dd>{value || <span className="text-muted">—</span>}</dd>
          </div>
        ))}
      </dl>
      <CaseIntakePanel ctx={ctx} caseId={c.id} preCase={c.nature === "CASE" && c.status === "ACTIVE" && Boolean(c.preStage) && c.preStage !== "RESOLVIDO_SEM_ACAO"} />
      <CaseSectionsNav base={`/processos/${c.id}`} current={tab} tabs={tabs} />

      {tab === "resumo" ? (
        <div className="grid gap-4 lg:grid-cols-3">
          <div className="order-first lg:col-span-3"><CaseStandingCard ctx={ctx} caseId={c.id} orgName={organization.name} /></div>
          <div className="order-first empty:hidden lg:col-span-3"><LimitationCard ctx={ctx} caseId={c.id} leadId={c.leadId} offerNew={c.nature === "CASE" && c.status !== "CLOSED" && c.status !== "ARCHIVED"} /></div>
          <div className="order-first empty:hidden lg:col-span-3"><SettlementPanel ctx={ctx} caseId={c.id} orgName={organization.name} onlyIfRelevant /></div>
          <div className="space-y-4 lg:col-span-2">
          {clientCards.map((person) => (
            <Card key={person.id} data-testid="case-client">
              <CardHeader title="Dados do cliente" description="Cadastro da pessoa, separado dos dados do processo." action={<Link href={`/clientes/${person.id}`} className={buttonVariants({ size: "sm", variant: "secondary" })}>Abrir cadastro</Link>} />
              <CardBody>
                <dl className="grid gap-4 sm:grid-cols-2">
                  <Item label="Nome">{person.name}</Item>
                  <Item label="CPF / CNPJ">{person.document}</Item>
                  <Item label="Telefone">{person.phone ? <a className="underline" href={`tel:${person.phone.replace(/[^\d+]/g, "")}`}>{formatPhone(person.phone)}</a> : null}</Item>
                  <Item label="E-mail">{person.email}</Item>
                </dl>
              </CardBody>
            </Card>
          ))}
          <Card>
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
          </div>
          {/* no celular, as próximas atividades vêm antes dos dados */}
          <div className="contents lg:block lg:space-y-4">
            <div className="order-first"><CasePendingCard ctx={ctx} caseId={c.id} tz={tz} /></div>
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
                  <Link href={`/processos/${c.id}?aba=portal`} className={cn(buttonVariants({ size: "sm", variant: "secondary" }), "h-auto max-w-full whitespace-normal py-1.5 text-center")}>Portal do cliente: andamentos em linguagem simples</Link>
                </CardBody>
              </Card>
            ) : null}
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
            <h2 id="case-chat-heading" className="text-lg font-semibold">WhatsApp do processo</h2>
            <p className="text-sm text-muted">Acompanhe e responda às conversas vinculadas sem sair desta visão geral.</p>
          </div>
          <CaseChatPanel ctx={ctx} caseId={c.id} selectedConversationId={sp.conversa} />
        </section>
      ) : null}

      {tab === "notas" ? (
        <CaseNotesPanel
          canWrite={canWrite}
          tz={tz}
          notes={caseNotes.map((n) => ({ id: n.id, title: n.title, body: n.body, pinned: n.pinned, authorName: n.authorName, createdAt: n.createdAt.toISOString(), bulk: n.bulkId !== null, attachments: n.attachments }))}
          events={noteHistory.map((e) => ({ id: e.id, kind: e.kind, detail: e.detail, previous: e.previous, userName: e.userName, createdAt: e.createdAt.toISOString() }))}
        />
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
                      {noticeTask ? <NewActivityDialog {...noticeTask} label="Criar tarefa no FUNC" size="sm" variant="secondary" notice={{ id: n.id, title: n.title, fromFunc: n.sourceSystem === "LEGALMAIL" }} /> : null}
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

      {tab === "partes" || tab === "equipe" ? (
        // quem chega por um link de "equipe" vê a equipe primeiro
        <div className={`flex gap-4 ${tab === "equipe" ? "flex-col-reverse" : "flex-col"}`}>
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
          <MembersPanel
            caseId={c.id}
            canWrite={canWrite}
            confidential={c.confidential}
            members={c.members.map((m) => ({ userId: m.userId, name: m.user.name, email: m.user.email, role: m.role }))}
            candidates={await listAssignableMembers(ctx)}
          />
        </div>
      ) : null}

      {tab === "andamentos" ? <Timeline caseId={c.id} ctx={ctx} tz={tz} limit={Number(sp.limite) || CASE_EVENTS_PAGE} canWrite={canWrite} orgName={organization.name} /> : null}

      {tab === "documentos" && canDocs ? <MissingCourtDocuments caseId={c.id} ctx={ctx} /> : null}

      {tab === "documentos" ? (
        <DocumentsPanel
          owner={{ caseId: c.id }}
          canWrite={can(ctx, "documents:write")}
          timezone={tz}
          revalidate={`/processos/${c.id}`}
          documents={(await listDocuments(ctx, { caseId: c.id })).map((d) => ({ id: d.id, name: d.name, mimeType: d.mimeType, sizeBytes: d.sizeBytes, createdAt: d.createdAt.toISOString(), currentVersion: d.currentVersion }))}
        />
      ) : null}

      {tab === "documentos" && canDocs ? (
        <LinkedDocumentsCard
          caseId={c.id}
          canWrite={can(ctx, "documents:write")}
          rows={(await listLinkedDocuments(ctx, { caseId: c.id })).map((d) => ({ id: d.id, name: d.name, url: d.url, kind: d.kind, source: d.source, when: formatDateTime(d.originalAt ?? d.createdAt) }))}
        />
      ) : null}

      {tab === "documentos" && canDocs ? <SignaturesPanel ctx={ctx} caseId={c.id} caseLabel={c.number ?? c.title} /> : null}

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
              {canWrite ? <div className="mt-4 border-t border-border pt-4"><LinkForm caseId={c.id} /></div> : null}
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
          <SettlementPanel ctx={ctx} caseId={c.id} orgName={organization.name} />
          {!can(ctx, "finance:read") ? <p className="text-sm text-muted">Honorários visíveis só para o Financeiro.</p> : null}
          {can(ctx, "finance:write") || can(ctx, "cases:write") ? (
            <p className="text-sm">
              <Link href={`/financeiro/solicitacoes/nova?processo=${c.id}`} className="font-medium text-primary-text hover:underline">Pedir lançamento ao Financeiro</Link>
              <span className="text-muted"> · </span>
              <Link href="/financeiro/solicitacoes" className="text-primary-text hover:underline">ver pedidos</Link>
            </p>
          ) : null}
          {caseFees ? (
            <Card data-testid="case-fees-summary">
              <CardHeader
                title="Honorários do processo"
                description="Contratado em valor fixo; recebido e em aberto conforme os lançamentos deste processo."
                action={can(ctx, "finance:write") ? <Link href={`/financeiro/lancamentos/novo?processo=${c.id}${ourClients[0] ? `&cliente=${ourClients[0].client!.id}` : ""}`} className={buttonVariants({ size: "sm" })}>Lançar</Link> : undefined}
              />
              <CardBody className="space-y-3">
                <dl className="grid gap-4 sm:grid-cols-3">
                  <Item label="Contratado">{formatMoneyBR(caseFees.contractedFixed)}</Item>
                  <Item label="Recebido">{formatMoneyBR(caseFees.finance.receivable.paid)}</Item>
                  <Item label="Em aberto">{formatMoneyBR(caseFees.finance.receivable.remaining)}</Item>
                </dl>
                <Link href={`/financeiro/honorarios?processo=${c.id}`} className="text-sm text-primary-text hover:underline">Ver e registrar honorários</Link>
              </CardBody>
            </Card>
          ) : null}
          <Card>
            <CardHeader title="Cálculos do processo" description="Atrasados, débitos, verbas e prazos calculados e salvos neste processo. Ferramenta de apoio." />
            <CardBody>
              {caseCalcs.length === 0 ? <p className="text-sm text-muted">Nenhum cálculo salvo neste processo.</p> : (
                <ul className="mb-3 divide-y divide-border">
                  {caseCalcs.map((x) => (
                    <li key={x.id} className="flex flex-wrap justify-between gap-2 py-2 text-sm">
                      <Link href={`/calculos/${x.id}`} className="font-medium hover:underline">{x.title}</Link>
                      <span className="text-xs text-muted">{x.kind !== "PRAZO" ? formatMoneyBR(x.total) : "prazo"} · {formatDate(x.createdAt, tz)}</span>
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

      {tab === "historico" ? <div className="mb-4"><CasePendingCard ctx={ctx} caseId={c.id} tz={tz} /></div> : null}

      {tab === "historico" && history ? (
        <Card>
          <CardHeader title="Histórico" description="Tudo o que aconteceu no processo, do mais recente ao mais antigo: andamentos, tarefas, prazos, petições, documentos e anotações. Documentos abrem no painel à direita." action={<FullTimelineButton caseId={c.id} />} />
          {canWrite ? (
            <div className="px-4 pb-1 sm:px-5">
              <details id="nova-anotacao" open={sp.nota === "1"} className="rounded-lg border border-border bg-surface-2 px-3 py-2">
                <summary className="cursor-pointer text-sm font-medium text-primary-text">+ Nova anotação</summary>
                <div className="pt-3"><NoteForm caseId={c.id} taskAssigneeId={can(ctx, "tasks:write") ? ctx.userId : undefined} /></div>
              </details>
            </div>
          ) : null}
          <CardBody>
            <ConsolidatedHistoryPanel items={history} timezone={tz} />
          </CardBody>
        </Card>
      ) : null}

    </div>
  );
}

/** Sem isto a aba fica vazia sem explicação quando os anexos do tribunal não foram gravados. */
async function MissingCourtDocuments({ caseId, ctx }: { caseId: string; ctx: Parameters<typeof listCaseEvents>[0] }) {
  const events = await listCaseEvents(ctx, caseId, "IMPORTED", CASE_EVENTS_MAX);
  const missing = events.flatMap((event) => event.documents).filter((d) => d.status !== "captured" && d.status !== "removed");
  if (!missing.length) return null;
  const failed = missing.filter((d) => d.status === "save_failed" || d.status === "failed").length;
  const waiting = missing.filter((d) => d.status === "pending").length;
  const unavailable = missing.length - failed - waiting;
  const parts = [failed ? `${failed} com falha` : null, waiting ? `${waiting} aguardando o próximo lote` : null, unavailable ? `${unavailable} não baixado(s) do tribunal` : null].filter(Boolean).join(", ");
  return (
    <p className="mb-4 rounded-md border border-warning/40 bg-warning-bg px-3 py-2 text-sm" data-testid="court-documents-missing">
      {missing.length === 1 ? "1 documento do tribunal ainda não está" : `${missing.length} documentos do tribunal ainda não estão`} nesta aba: {parts}.{" "}
      <Link className="font-medium text-primary-text hover:underline" href={`/processos/${caseId}?aba=andamentos`}>Ver o motivo de cada um</Link>
    </p>
  );
}

async function Timeline({ caseId, ctx, tz, limit, canWrite, orgName }: { caseId: string; ctx: Parameters<typeof listCaseEvents>[0]; tz: string; limit: number; canWrite: boolean; orgName: string }) {
  const [events, totalEvents] = await Promise.all([listCaseEvents(ctx, caseId, undefined, limit), countCaseEvents(ctx, caseId)]);
  const nextLimit = Math.min(Math.max(limit, CASE_EVENTS_PAGE) + CASE_EVENTS_PAGE, CASE_EVENTS_MAX);
  const instances = await instancesForEvents(ctx, caseId, events);
  const targets = can(ctx, "whatsapp:read") ? await caseMessageTargets(ctx, caseId, orgName) : [];
  const ai = await movementAiAvailability(ctx, caseId);
  return (
    <Card>
      <CardHeader title="Linha do tempo" description="Tudo numa lista só, do mais recente ao mais antigo. Abra um evento para visualizar os arquivos capturados." />
      <CardBody>
        {ai.notice && events.some((e) => e.source === "IMPORTED") ? <p className="mb-3 text-xs text-muted" data-testid="movement-ai-notice">{ai.notice}</p> : null}
        <TimelineTree
          timezone={tz}
          events={events.map(({ aiInterpretation, ...event }) => ({ ...event, occurredAt: event.occurredAt.toISOString(), instance: instances.get(event.id), interpretation: ai.confidential ? null : cachedInterpretation({ ...event, aiInterpretation }) }))}
          canInterpret={ai.canAsk}
          caseId={caseId}
          canWrite={canWrite}
          clientTargets={targets}
        />
        {totalEvents > 0 ? (
          <p className="mt-3 text-xs text-muted" data-testid="timeline-count">
            Mostrando {events.length.toLocaleString("pt-BR")} de {totalEvents.toLocaleString("pt-BR")} movimentações (as mais recentes primeiro).
            {events.length < totalEvents && events.length < CASE_EVENTS_MAX ? (
              <> <Link scroll={false} className="font-medium text-primary-text hover:underline" data-testid="timeline-more" href={`/processos/${caseId}?aba=andamentos&limite=${nextLimit}`}>Mostrar mais antigas</Link></>
            ) : null}
            {events.length < totalEvents && events.length >= CASE_EVENTS_MAX ? <> Este é o máximo exibido de uma vez.</> : null}
          </p>
        ) : null}
      </CardBody>
    </Card>
  );
}
