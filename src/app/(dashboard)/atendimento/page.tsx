import { CHAT_STATUS_COLORS } from "@/lib/whatsapp/dashboard-colors";
import { listClocks } from "@/server/services/limitation.service";
import { officeHasAutoReplies } from "@/server/services/chat-bot.service";
import { getTranscriber } from "@/lib/ai/gemini";
import { listChatResources } from "@/server/services/chat-workbench.service";
import { viewHref } from "@/lib/whatsapp/workbench";
import { SERVICE_STATUSES, SERVICE_STATUS_LABEL, type ServiceStatus, isClosedService } from "@/lib/whatsapp/lifecycle";
import type { Metadata } from "next";
import { BarChart3, ClipboardList, Gauge, Mail, MessageSquare, Search, SlidersHorizontal } from "lucide-react";
import { PageActionsMenu } from "@/components/layout/page-actions-menu";
import Link from "next/link";
import { AccessDenied } from "@/components/layout/access-denied";
import { PageHeader } from "@/components/layout/page-header";
import { Alert } from "@/components/ui/alert";
import { Card, CardBody } from "@/components/ui/card";
import { buttonVariants } from "@/components/ui/button";
import { Input, Select } from "@/components/ui/form";
import { db } from "@/lib/db/client";
import { formatWait } from "@/lib/whatsapp/wait-time";
import { formatWaId } from "@/lib/whatsapp/phone";
import { can } from "@/server/context";
import { ensureWorkspace, listMyChannels } from "@/server/services/cowork-channel.service";
import { TYPE_LABEL } from "@/lib/whatsapp/constants";
import { requireTenant } from "@/server/session";
import { getAccount, listQuickReplies, listTemplatesLocal } from "@/server/services/whatsapp-account.service";
import { CONVERSATIONS_PAGE, listConversations, listConversationsAwaitingReply, openConversation, teamForAssignment, type ConversationDrill, type ConversationFilter } from "@/server/services/whatsapp.service";
import { listQueues, myAvailability } from "@/server/services/chat-queue.service";
import { AvailabilityButton } from "@/modules/whatsapp/availability-button";
import { connectionOverview } from "@/server/services/whatsapp-connection.service";
import { ConnectionStatus } from "@/modules/whatsapp/connection-status";
import { MessageSearch } from "@/modules/whatsapp/message-search";
import { currentText } from "@/modules/whatsapp/message-view";
import { conversationMeta, listFields, listLabels } from "@/server/services/chat-meta.service";
import { Avatar } from "@/modules/whatsapp/avatar";
import { labelStyle } from "@/modules/whatsapp/label-style";
import { AutoRefresh } from "@/modules/whatsapp/auto-refresh";
import { ChatPane } from "@/modules/whatsapp/chat-pane";
import { conversationPanel } from "@/server/services/chat-panel.service";
import { listNumbers } from "@/server/services/whatsapp-numbers.service";
import { getExtrasSettings, formStatus, listFollowUps, listForms, listScheduled } from "@/server/services/chat-extras.service";
import { listAgents } from "@/server/services/chat-queue.service";
import type { ConversationExtrasData } from "@/modules/whatsapp/extras-ui";
import type { ConvToolsData } from "@/modules/whatsapp/tools-ui";
import { listChatStatuses, listChecklists, listLibrary } from "@/server/services/chat-tools.service";
import { transcriptsFor } from "@/server/services/chat-transcribe.service";

export const metadata: Metadata = { title: "WhatsApp" };
export const dynamic = "force-dynamic";

const FILTERS: { key: ConversationFilter; label: string }[] = [
  { key: "all", label: "Todas" },
  { key: "open", label: "Abertas" },
  { key: "waiting", label: "Sem resposta" },
  { key: "mine", label: "Minhas" },
  { key: "unassigned", label: "Sem responsável" },
  { key: "closed", label: "Encerradas" },
];
function listTime(d: Date | null, tz: string): string {
  if (!d) return "";
  const ymd = (x: Date) => x.toLocaleDateString("en-CA", { timeZone: tz });
  const now = new Date();
  if (ymd(d) === ymd(now)) return d.toLocaleTimeString("pt-BR", { timeZone: tz, hour: "2-digit", minute: "2-digit" });
  if (ymd(d) === ymd(new Date(now.getTime() - 86_400_000))) return "Ontem";
  return d.toLocaleDateString("pt-BR", { timeZone: tz, day: "2-digit", month: "2-digit" });
}
const EMPTY_TAB: Record<ConversationFilter, string> = {
  all: "Nenhuma conversa ainda", open: "Nenhuma conversa aberta", waiting: "Nenhum cliente sem resposta",
  mine: "Nenhuma conversa atribuída a você", unassigned: "Nenhuma conversa sem responsável", closed: "Nenhuma conversa encerrada ainda",
};
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** As mesmas cores do Painel do Chat (Aberto vermelho, Em atendimento azul, Aguardando amarelo). */
const STATUS_COLOR: Record<ServiceStatus, string> = { OPEN: CHAT_STATUS_COLORS.open, IN_SERVICE: CHAT_STATUS_COLORS.inService, WAITING: CHAT_STATUS_COLORS.waiting, RESOLVED: CHAT_STATUS_COLORS.resolved, CLOSED: CHAT_STATUS_COLORS.closed, UNDEFINED: CHAT_STATUS_COLORS.undefined };

export default async function AtendimentoPage({ searchParams }: { searchParams: Promise<{ f?: string; c?: string; q?: string; fila?: string; etq?: string; num?: string; s?:string; resp?: string; n?: string }> }) {
  const { ctx } = await requireTenant();
  if (!can(ctx, "whatsapp:read")) return <AccessDenied />;
  const sp = await searchParams;
  const serviceStatus=SERVICE_STATUSES.includes(sp.s as ServiceStatus)?sp.s as ServiceStatus:undefined;
  // Vindo do Painel do Chat: "pendentes" = não resolvidos (aberto, em atendimento, aguardando); resp = responsável ("ninguem" = sem responsável); fila=nenhuma = fora de fila.
  const pendingOnly = sp.s === "pendentes";
  const respParam = sp.resp === "ninguem" || (sp.resp && UUID.test(sp.resp)) ? sp.resp : undefined;
  const noQueue = sp.fila === "nenhuma";
  const sValue = pendingOnly ? "pendentes" : serviceStatus;
  const filter = serviceStatus&&isClosedService(serviceStatus)?"closed":FILTERS.find((f) => f.key === sp.f)?.key ?? "all";
  const account = await getAccount(ctx);
  const manage = can(ctx, "whatsapp:manage");
  if (!account) {
    return (
      <div className="mx-auto h-full max-w-5xl overflow-y-auto p-4 md:p-8">
        <PageHeader title="WhatsApp" description="Um espaço para atender clientes, organizar a equipe e acompanhar cada conversa." actions={<div className="flex gap-3 text-sm underline"><Link href="/atendimento/email">E-mail</Link><Link href="/atendimento/gestor">Gestor diário</Link><Link href="/atendimento/operacoes">Operações</Link></div>}/>
        <Card className="mb-5"><CardBody className="py-8 sm:py-12">
          <span className="mb-5 inline-flex rounded-2xl bg-primary/10 p-4 text-primary-text"><MessageSquare className="h-7 w-7" aria-hidden /></span>
          <h2 className="text-xl font-semibold tracking-tight">Prepare seu espaço de atendimento</h2>
          <p className="mt-2 max-w-xl text-sm leading-6 text-muted">Reúna as conversas do WhatsApp e os dados dos clientes. Sua equipe acompanha responsáveis, tarefas e processos durante o atendimento.</p>
          {manage ? <Link href="/atendimento/configuracoes" className={`${buttonVariants({})} mt-5`}>Configurar número do escritório</Link> : null}
          <ol className="mt-8 grid gap-4 border-t border-border pt-5 sm:grid-cols-3">{["Conecte um número", "Organize filas e responsáveis", "Atenda com o contexto do cliente"].map((step, index) => <li key={step} className="flex items-start gap-3 text-sm"><span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full border border-border text-xs text-muted">{index + 1}</span><span>{step}</span></li>)}</ol>
        </CardBody></Card>
        <Alert tone="info">
          O WhatsApp ainda não foi conectado. {manage ? <>Conecte o número em <Link className="underline" href="/atendimento/configuracoes">Configurações do WhatsApp</Link>.</> : "Peça a um administrador para conectar o número."}
        </Alert>
      </div>
    );
  }
  const savedViews = (await listChatResources(ctx)).filter(r=>r.kind==="VIEW");
  const queues = await listQueues(ctx);
  const queueId = sp.fila && UUID.test(sp.fila) && queues.some((x) => x.id === sp.fila) ? sp.fila : undefined;
  const labels = await listLabels(ctx);
  const labelId = sp.etq && UUID.test(sp.etq) && labels.some((x) => x.id === sp.etq) ? sp.etq : undefined;
  const writer = can(ctx, "whatsapp:write");
  const available = writer ? await myAvailability(ctx) : true;
  const numbers = await listNumbers(ctx);
  const connections = await connectionOverview(ctx);
  const multi = numbers.length > 1;
  const numId = sp.num && UUID.test(sp.num) && numbers.some((n) => n.id === sp.num) ? sp.num : undefined;
  const unresolvedSet = ["OPEN", "IN_SERVICE", "WAITING"];
  const drill: ConversationDrill | undefined = pendingOnly || respParam || noQueue || (serviceStatus && unresolvedSet.includes(serviceStatus))
    ? { ...(pendingOnly ? { serviceStatuses: unresolvedSet } : serviceStatus && unresolvedSet.includes(serviceStatus) ? { serviceStatuses: [serviceStatus] } : {}), ...(respParam ? { assignedToId: respParam === "ninguem" ? null : respParam } : {}), ...(noQueue ? { noQueue: true } : {}) }
    : undefined;
  const limit = Math.min(Math.max(Number(sp.n) || CONVERSATIONS_PAGE, CONVERSATIONS_PAGE), 2000);
  const list = await listConversations(ctx, filter, sp.q, queueId, labelId, numId, drill?.serviceStatuses ? undefined : serviceStatus, drill, limit);
  // "Sem resposta" tem consulta própria: quando a página enche, conta o total para mostrar "X de N".
  const waitingTotal = filter === "waiting" && list.length >= limit ? (await listConversationsAwaitingReply(ctx, { search: sp.q?.trim().slice(0, 80), queueId, labelId, accountId: numId, serviceStatus: drill?.serviceStatuses ? undefined : serviceStatus, limit: 10_000 })).length : 0;
  const narrowed = Boolean(sp.q?.trim() || queueId || labelId || numId || sValue || respParam || noQueue);
  const respName = respParam && respParam !== "ninguem" ? (await db.user.findFirst({ where: { id: respParam, memberships: { some: { organizationId: ctx.organizationId } } }, select: { name: true } }))?.name ?? "Usuário removido" : null;
  const drillParts = [
    pendingOnly ? "Não resolvidas" : serviceStatus ? SERVICE_STATUS_LABEL[serviceStatus] : null,
    respParam === "ninguem" ? (noQueue ? "Sem responsável" : queueId ? `Fila ${queues.find((x) => x.id === queueId)?.name ?? ""}, sem responsável` : "Sem responsável") : respName,
  ].filter(Boolean);
  const selectedId = sp.c && UUID.test(sp.c) ? sp.c : null;
  const opened = selectedId ? await openConversation(ctx, selectedId).catch(() => null) : null;
  const [team, quick, templates] = opened ? await Promise.all([teamForAssignment(ctx), listQuickReplies(ctx), listTemplatesLocal(ctx)]) : [[], [], []];
  const limitation = opened ? (await listClocks(ctx, {
    leadIds: opened.conversation.lead ? [opened.conversation.lead.id] : [],
    caseIds: [opened.conversation.case, ...opened.conversation.caseLinks.map((l) => l.case)].flatMap((x) => (x ? [x.id] : [])),
    clientId: opened.conversation.client?.id ?? null, openOnly: true,
  }).catch(() => []))[0] : undefined;
  const [fields, cmeta] = opened ? await Promise.all([listFields(ctx, true), conversationMeta(ctx, opened.conversation.id)]) : [[], { labelIds: [] as string[], values: {} as Record<string, string> }];
  const side = opened ? JSON.parse(JSON.stringify(await conversationPanel(ctx, opened.conversation.id))) : null;
  let extras: ConversationExtrasData | null = null;
  if (opened) {
    const [settings, followUps, scheduled, forms, agents, survey] = await Promise.all([
      getExtrasSettings(ctx), listFollowUps(ctx, { conversationId: opened.conversation.id }), listScheduled(ctx, opened.conversation.id), listForms(ctx, true), listAgents(ctx).catch(() => [] as { id: string; name: string }[]),
      db.whatsappSurvey.findFirst({ where: { conversationId: opened.conversation.id, organizationId: ctx.organizationId }, orderBy: { askedAt: "desc" }, select: { status: true, score: true } }),
    ]);
    const statuses = await Promise.all(forms.map((f) => formStatus(ctx, opened.conversation.id, f.id)));
    extras = {
      conversationId: opened.conversation.id, canWrite: writer, scheduledEnabled: settings.scheduledEnabled, npsEnabled: settings.npsEnabled, aiSummaryEnabled: settings.aiSummaryEnabled, canAi: can(ctx, "ai:use"), me: ctx.userId,
      agents: agents.map((a) => ({ id: a.id, name: a.name })),
      followUps: followUps.map((f) => ({ id: f.id, dueAt: f.dueAt.toISOString(), note: f.note, assigneeId: f.assigneeId })),
      scheduled: scheduled.slice(0, 8).map((m) => ({ id: m.id, body: m.body, sendAt: m.sendAt.toISOString(), status: m.status, error: m.error })),
      survey, forms: statuses.map((x) => ({ id: x.id, name: x.name, filled: x.filled, total: x.total, missingRequired: x.missingRequired })),
    };
  }
  let tools: ConvToolsData | null = null;
  let transcripts: Record<string, string> = {};
  const botOffice = opened ? await officeHasAutoReplies(ctx.organizationId) : false;
  let canTranscribe = false;
  if (opened) {
    const [statuses, checklists, library, st] = await Promise.all([listChatStatuses(ctx), listChecklists(ctx, true), listLibrary(ctx, true), getExtrasSettings(ctx)]);
    const row = await db.whatsappConversation.findFirst({ where: { id: opened.conversation.id, organizationId: ctx.organizationId }, select: { chatStatusId: true } });
    const audioIds = opened.messages.filter((m) => m.type === "audio" && m.direction !== "NOTE").map((m) => m.id);
    transcripts = audioIds.length ? await transcriptsFor(ctx, audioIds).catch(() => ({})) : {};
    canTranscribe = st.transcribeEnabled && can(ctx, "ai:use") && getTranscriber() !== null;
    const fwd = opened.messages.filter((m) => m.direction !== "NOTE" && !m.deletedAt && (currentText(m) ?? "").trim()).slice(-8).reverse().map((m) => ({ id: m.id, label: `${m.direction === "IN" ? "Cliente" : "Equipe"}: ${(currentText(m) ?? "").replace(/\s+/g, " ").slice(0, 50)}` }));
    // Encaminhar ao Cowork: só quem escreve e compartilha no Cowork; conversas arquivadas ficam de fora.
    const coworkOk = can(ctx, "cowork:write") && can(ctx, "cowork:share");
    const channels = coworkOk ? await ensureWorkspace(ctx).then(() => listMyChannels(ctx)).catch(() => []) : [];
    const coworkMsgs = opened.messages
      .filter((m) => m.direction !== "NOTE" && !m.deletedAt && ((currentText(m) ?? "").trim() || m.hasMedia))
      .slice(-15).reverse()
      .map((m) => {
        const kind = m.hasMedia ? `[${TYPE_LABEL[m.type] ?? "Arquivo"}] ` : "";
        return { id: m.id, label: `${m.direction === "IN" ? "Cliente" : "Equipe"}: ${kind}${(currentText(m) ?? "").replace(/\s+/g, " ").slice(0, 50)}`.trim() };
      });
    tools = {
      cowork: coworkOk ? { channels: channels.map((c) => ({ id: c.id, name: c.kind === "CHANNEL" ? `#${c.name}` : c.name })), messages: coworkMsgs } : null,
      conversationId: opened.conversation.id, canWrite: writer, statusId: row?.chatStatusId ?? null,
      statuses: statuses.map((x) => ({ id: x.id, name: x.name, color: x.color })),
      checklists: checklists.map((c) => ({ id: c.id, title: c.title })), library: library.map((f) => ({ id: f.id, title: f.title })),
      forwardable: fwd,
      others: list.filter((c) => c.id !== opened.conversation.id && c.status === "OPEN").slice(0, 40).map((c) => ({ id: c.id, name: c.client?.name ?? c.contactName ?? formatWaId(c.waId) })),
    };
  }
  const qs = (o: Record<string, string | undefined>) => {
    const p = new URLSearchParams();
    if ((o.f ?? filter) === filter) {
      if (sValue) p.set("s", sValue);
      if (respParam) p.set("resp", respParam);
      if (noQueue && !o.fila) p.set("fila", "nenhuma");
    }
    for (const [k, v] of Object.entries(o)) if (v) p.set(k, v);
    const s = p.toString();
    return `/atendimento${s ? `?${s}` : ""}`;
  };

  const activeFilters = (queueId ? 1 : 0) + (labelId ? 1 : 0);
  const MAIN_FILTERS = (["all", "waiting", "mine", "unassigned"] as const).map((k) => FILTERS.find((f) => f.key === k)!);
  const filterLink = (f: (typeof FILTERS)[number]) => <Link key={f.key} aria-current={f.key === filter ? "page" : undefined} href={qs({ f: f.key, q: sp.q, fila: queueId, etq: labelId, num: numId })} className={`rounded-full border px-2.5 py-1.5 text-xs ${f.key === filter ? "border-primary/20 bg-primary/10 font-semibold text-primary-text" : "border-transparent text-muted hover:bg-surface-2 hover:text-fg"}`}>{f.label}</Link>;
  const chat = opened;
  return (
    <div className="flex h-full min-h-0 flex-col overflow-hidden bg-surface" data-testid="atendimento">
      <AutoRefresh />
      <header className={`${chat ? "hidden lg:flex [@media(max-height:560px)]:hidden" : "flex"} shrink-0 flex-wrap items-center justify-between gap-2 border-b border-border bg-surface px-3 py-2.5 sm:px-5`}>
        <div className="flex items-center gap-3">
          <span className="flex h-10 w-10 items-center justify-center rounded-xl border border-border bg-surface-2"><MessageSquare className="h-5 w-5 text-primary-text" aria-hidden /></span>
          <div><h1 className="text-base font-semibold tracking-tight">WhatsApp</h1><p className="mt-0.5 text-xs text-muted">{multi ? `${numbers.length} números` : account.displayPhone ?? account.label}</p></div>
        </div>
        <div className="flex items-center gap-2">
          <nav aria-label="Canais de atendimento" className="flex items-center rounded-xl bg-surface-2 p-1 text-xs font-medium">
            <Link href="/atendimento" aria-current="page" className="rounded-lg bg-surface px-3 py-2 shadow-sm">WhatsApp</Link>
            <Link href="/atendimento/email" className="inline-flex items-center gap-1.5 rounded-lg px-3 py-2 text-muted hover:text-fg"><Mail className="h-3.5 w-3.5" aria-hidden />E-mail</Link>
          </nav>
          {manage ? <><Link href="/atendimento/painel" className={buttonVariants({ size: "sm", variant: "secondary" })}><Gauge className="mr-1.5 h-3.5 w-3.5" aria-hidden />Painel</Link><Link href="/atendimento/relatorios" className={buttonVariants({ size: "sm", variant: "secondary" })}><BarChart3 className="mr-1.5 h-3.5 w-3.5" aria-hidden />Relatórios</Link></> : null}
          {can(ctx, "tasks:read") ? <Link href="/atendimento/gestor" className={buttonVariants({ size: "sm", variant: "secondary" })}><ClipboardList className="mr-1.5 h-3.5 w-3.5" aria-hidden />Gestor diário</Link> : null}
          {writer ? <AvailabilityButton available={available} /> : null}
          <PageActionsMenu iconOnly label="Ferramentas do atendimento" items={[
            ...(writer ? [{ href: "/atendimento/operacoes", label: "Operações" }] : []),
            ...(manage ? [{ href: "/atendimento/configuracoes", label: "Configurações" }] : []),
          ]} />
        </div>
      </header>
      {!account.enabled ? <Alert tone="warning" className="m-2">O atendimento está desligado: mensagens novas não estão sendo recebidas.</Alert> : null}
      <ConnectionStatus numbers={connections} timeZone={ctx.timezone} manage={manage} chatOpen={!!opened} />
      <div className="flex min-h-0 flex-1">
        <section className={`${chat ? "hidden lg:flex" : "flex"} chat-inbox-column min-h-0 w-full flex-col border-r border-border bg-surface lg:shrink-0`} aria-label="Conversas">
          {savedViews.length>0&&<nav aria-label="Listas salvas" className="flex flex-wrap gap-2 border-b border-border p-3 text-xs">{savedViews.map(v=><Link className="rounded-full border border-border px-2 py-1" key={v.id} href={viewHref(v.payload)}>{v.name}</Link>)}</nav>}
          <form action="/atendimento" className="px-4 pb-3 pt-4">
            <input type="hidden" name="f" value={filter} />
            {queueId ? <input type="hidden" name="fila" value={queueId} /> : noQueue ? <input type="hidden" name="fila" value="nenhuma" /> : null}
            {respParam ? <input type="hidden" name="resp" value={respParam} /> : null}
            {labelId ? <input type="hidden" name="etq" value={labelId} /> : null}
            {numId ? <input type="hidden" name="num" value={numId} /> : null}
            <div className="relative">
              <Search className="pointer-events-none absolute left-3 top-3 h-4 w-4 text-muted" aria-hidden="true" />
              <Input name="q" defaultValue={sp.q ?? ""} aria-label="Buscar conversa" placeholder="Buscar conversa…" className="rounded-xl bg-surface-2 pl-9" />
            </div>
            <details className="mt-3"><summary className="cursor-pointer text-xs text-muted">Situação do atendimento{pendingOnly ? " · Não resolvidas" : serviceStatus ? ` · ${SERVICE_STATUS_LABEL[serviceStatus]}` : ""}</summary><div className="mt-2 flex items-center gap-2"><Select name="s" aria-label="Filtrar situação do atendimento" defaultValue={sValue??""} className="h-9 min-w-0 flex-1 text-xs"><option value="">Todas as situações</option><option value="pendentes">Não resolvidas</option>{SERVICE_STATUSES.map(s=><option key={s} value={s}>{SERVICE_STATUS_LABEL[s]}</option>)}</Select><button type="submit" className="h-9 rounded-lg border border-border px-3 text-xs hover:bg-surface-2">Filtrar</button></div></details>
          </form>
          <MessageSearch accountId={numId} timeZone={ctx.timezone} />
          <nav aria-label="Caixas de conversa" className="flex flex-wrap items-start gap-1.5 border-b border-border px-4 py-3">
            {MAIN_FILTERS.map(filterLink)}
            <details open={!MAIN_FILTERS.some((f) => f.key === filter)} data-testid="wa-more-filters">
              <summary className="cursor-pointer list-none rounded-full border border-border px-2.5 py-1.5 text-xs text-muted hover:bg-surface-2 hover:text-fg [&::-webkit-details-marker]:hidden">Mais ▾</summary>
              <div className="mt-1.5 flex flex-wrap gap-1.5">{FILTERS.filter((f) => !MAIN_FILTERS.includes(f)).map(filterLink)}</div>
            </details>
          </nav>
          {multi ? (
            <div className="flex flex-wrap gap-1 border-b border-border p-2" data-testid="wa-number-filter" aria-label="Número do WhatsApp">
              <Link href={qs({ f: filter, q: sp.q, fila: queueId, etq: labelId })} className={`rounded-md px-2 py-1 text-xs ${!numId ? "bg-primary text-primary-fg" : "hover:bg-surface-2"}`}>Todos os números</Link>
              {numbers.filter((n) => n.enabled || n.id === numId).map((n) => <Link key={n.id} href={qs({ f: filter, q: sp.q, fila: queueId, etq: labelId, num: n.id })} className={`rounded-md px-2 py-1 text-xs ${n.id === numId ? "bg-primary text-primary-fg" : "hover:bg-surface-2"}`}>{n.label}</Link>)}
            </div>
          ) : null}
          {queues.length > 0 || labels.length > 0 ? (
            <details className="border-b border-border" open={activeFilters > 0}>
              <summary className="flex cursor-pointer items-center gap-1 px-3 py-1.5 text-xs text-muted hover:bg-surface-2"><SlidersHorizontal className="h-3.5 w-3.5" aria-hidden="true" /> Filtros{activeFilters > 0 ? ` (${activeFilters})` : ""}</summary>
              {queues.length > 0 ? (
                <div className="flex flex-wrap gap-1 p-2" data-testid="wa-queue-filter">
                  <Link href={qs({ f: filter, q: sp.q, fila: noQueue ? "todas" : undefined, etq: labelId, num: numId })} className={`rounded-md px-2 py-1 text-xs ${!queueId ? "bg-primary text-primary-fg" : "hover:bg-surface-2"}`}>Todas as filas</Link>
                  {queues.map((x) => (
                    <Link key={x.id} href={qs({ f: filter, q: sp.q, fila: x.id, etq: labelId, num: numId })} className={`rounded-md px-2 py-1 text-xs ${x.id === queueId ? "bg-primary text-primary-fg" : "hover:bg-surface-2"}`}>
                      {x.name}{x.waiting > 0 ? ` (${x.waiting} na espera)` : ""}
                    </Link>
                  ))}
                </div>
              ) : null}
              {labels.length > 0 ? (
                <div className="flex flex-wrap gap-1 p-2" data-testid="wa-label-filter">
                  <Link href={qs({ f: filter, q: sp.q, fila: queueId, num: numId })} className={`rounded-full border border-transparent px-2 py-0.5 text-xs ${!labelId ? "bg-primary text-primary-fg" : "hover:bg-surface-2"}`}>Todas as etiquetas</Link>
                  {labels.map((l) => (
                    <Link key={l.id} href={qs({ f: filter, q: sp.q, fila: queueId, etq: l.id, num: numId })} className={`rounded-full border px-2 py-0.5 text-xs ${l.id === labelId ? "font-semibold" : "opacity-80 hover:opacity-100"}`} style={l.id === labelId ? labelStyle(l.color) : { borderColor: l.color }}>{l.name}</Link>
                  ))}
                </div>
              ) : null}
            </details>
          ) : null}
          {drillParts.length ? (
            <div className="flex items-center justify-between gap-2 border-b border-border bg-primary/5 px-3 py-2 text-xs" data-testid="wa-drill">
              <span className="min-w-0 truncate"><span className="text-muted">Do painel: </span><span className="font-medium">{drillParts.join(" · ")}</span></span>
              <span className="flex shrink-0 items-center gap-3">
                <Link href="/atendimento/painel" className="text-muted underline underline-offset-2 hover:text-fg">Painel</Link>
                <Link href="/atendimento" className="font-medium text-primary-text underline underline-offset-2">Limpar</Link>
              </span>
            </div>
          ) : null}
          <div className="border-b border-border px-3 py-1 text-[11px] text-muted" aria-live="polite">Exibindo {list.length}{waitingTotal > list.length ? ` de ${waitingTotal}` : ""} {Math.max(waitingTotal, list.length) === 1 ? "conversa" : "conversas"}</div>
          {sp.c && !opened ? <Alert tone="warning" className="m-2">Essa conversa não existe ou você não tem acesso.</Alert> : null}
          <ul className="min-h-0 flex-1 space-y-1 overflow-y-auto p-2" data-testid="wa-list">
            {list.length === 0 ? <li className="px-5 py-12 text-center"><Search className="mx-auto mb-3 h-6 w-6 text-muted" aria-hidden />{narrowed ? <><p className="text-sm font-medium">Nenhuma conversa encontrada</p><p className="mt-1 text-xs text-muted">{filter === "waiting" ? "Nenhum atendimento sem resposta com estes filtros." : "Tente outro nome ou ajuste os filtros."}</p><Link href="/atendimento" className={`${buttonVariants({ size: "sm", variant: "secondary" })} mt-3`}>{sp.q?.trim() ? "Limpar busca" : "Limpar filtros"}</Link></> : <><p className="text-sm font-medium">{EMPTY_TAB[filter]}</p>{filter !== "all" ? <Link href="/atendimento" className="mt-2 inline-block text-xs font-medium text-primary-text underline">Ver todas</Link> : null}</>}</li> : null}
            {list.map((c) => {
              const name = c.client?.name ?? c.contactName ?? formatWaId(c.waId);
              // A lista é lida antes de a conversa ser aberta (e zerada): a que está aberta não aparece como não lida.
              const unread = c.id === opened?.conversation.id ? 0 : c.unreadCount;
              return (
                <li key={c.id}>
                  <Link aria-current={c.id === selectedId ? "page" : undefined} href={qs({ f: filter, q: sp.q, fila: queueId, etq: labelId, num: numId, c: c.id, n: limit > CONVERSATIONS_PAGE ? String(limit) : undefined })} className={`flex gap-3 rounded-lg border-l-2 px-3 py-3 text-sm transition-colors ${c.id === selectedId ? "border-primary bg-primary/10" : "border-transparent hover:bg-surface-2"}`}>
                    <Avatar name={name} size={36} conversationId={c.account.provider === "QR" ? c.id : undefined} />
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center justify-between gap-2">
                        <span className={`truncate ${unread > 0 ? "font-semibold" : "font-medium"}`}>{name}</span>
                        <span className={`shrink-0 text-[11px] ${unread > 0 ? "font-semibold text-primary-text" : "text-muted"}`}>{listTime(c.lastMessageAt, ctx.timezone)}</span>
                      </div>
                      <div className="flex items-center justify-between gap-2">
                        <span className="truncate text-xs text-muted">{c.lastPreview ?? "—"}</span>
                        {unread > 0 ? <span className="flex h-5 min-w-5 shrink-0 items-center justify-center rounded-full bg-primary px-1 text-[11px] font-semibold text-primary-fg" aria-label={`${unread} não lidas`}>{unread}</span> : null}
                      </div>
                      <div className="mt-1.5 flex flex-wrap items-center gap-1 text-xs">
                        <span className="rounded border px-1.5 py-0.5 font-medium" style={labelStyle(STATUS_COLOR[c.serviceStatus as ServiceStatus] ?? CHAT_STATUS_COLORS.undefined)}>{SERVICE_STATUS_LABEL[c.serviceStatus as ServiceStatus] ?? (c.status === "OPEN" ? "Aberto" : "Fechado")}</span>
                        {multi ? <span className="rounded bg-surface-2 px-1.5 py-0.5 text-muted" data-testid="wa-number-chip">{c.account.label}</span> : null}
                        {c.waitingMinutes !== null ? <span className="rounded bg-warning/10 px-1.5 py-0.5 font-semibold text-warning">Em espera há {formatWait(c.waitingMinutes).toLowerCase()}</span> : null}
                        <span className="truncate text-muted">{c.assignedTo?.name ?? "Sem responsável"}{c.queue ? ` · ${c.queue.name}` : ""}</span>
                        {c.labels.map(({ label }) => <span key={label.id} className="rounded-full border px-1.5" style={labelStyle(label.color)}>{label.name}</span>)}
                      </div>
                    </div>
                  </Link>
                </li>
              );
            })}
            {(filter === "waiting" ? waitingTotal > list.length : list.length >= limit) && limit < 2000 ? (
              <li className="p-2 text-center">
                <Link data-testid="wa-more" href={qs({ f: filter, q: sp.q, fila: queueId, etq: labelId, num: numId, c: selectedId ?? undefined, n: String(limit + CONVERSATIONS_PAGE) })} className="inline-block rounded-md border border-border px-3 py-1.5 text-xs font-medium text-primary-text hover:bg-surface-2">Mostrar mais conversas</Link>
              </li>
            ) : null}
          </ul>
        </section>
        <section className={`${chat ? "flex" : "hidden lg:flex"} min-h-0 min-w-0 flex-1`} aria-label="Conversa">
          {opened ? (
            <ChatPane
              key={opened.conversation.id}
              timeZone={ctx.timezone}
              historyCursor={opened.historyCursor}
              chat={{
                id: opened.conversation.id,
                profilePhoto: opened.conversation.account.provider === "QR",
                backHref: qs({ f: filter, q: sp.q, fila: queueId, etq: labelId, num: numId }),
                title: opened.conversation.client?.name ?? opened.conversation.contactName ?? formatWaId(opened.conversation.waId),
                phone: formatWaId(opened.conversation.waId),
                canSyncTemplates: manage,
                status: opened.conversation.status, serviceStatus:opened.conversation.serviceStatus,
                bot: { on: !opened.conversation.botPaused, office: botOffice },
                client: opened.conversation.client,
                case: opened.conversation.case,
                cases: opened.conversation.caseLinks.map(({ case: linkedCase }) => linkedCase),
                lead: opened.conversation.lead,
                limitation: limitation ? { text: limitation.text, href: limitation.href } : undefined,
                can: { cases: can(ctx, "cases:read"), tasks: can(ctx, "tasks:write"), events: can(ctx, "deadlines:write") || can(ctx, "tasks:write"), deadlines: can(ctx, "deadlines:write"), leads: can(ctx, "crm:write"), documents: can(ctx, "documents:write") },
                assignedToId: opened.conversation.assignedTo?.id ?? null,
                windowOpen: opened.conversation.windowOpen,
                windowClosesAt: opened.conversation.windowClosesAt?.toISOString() ?? null,
                canWrite: can(ctx, "whatsapp:write"),
                canLinkClient: can(ctx, "clients:read"),
                me: ctx.userId,
                queueId: opened.conversation.queue?.id ?? null,
                numberOff: numbers.some((n) => n.id === opened.conversation.accountId && !n.enabled),
                blocked: opened.conversation.blocked,
              }}
              messages={opened.messages.map((m) => ({ id: m.id, direction: m.direction as "IN" | "OUT" | "NOTE", type: m.type, body: m.body, mediaMime: m.mediaMime, mediaName: m.mediaName, hasMedia: m.hasMedia, mediaPending: m.mediaPending, archived: m.archived, status: m.status, error: m.error, automatic: m.automatic, historical: m.historical, createdAt: m.createdAt.toISOString(), authorName: m.author?.name ?? null, editedBody: m.editedBody, editedAt: m.editedAt, deletedAt: m.deletedAt, reactions: m.reactions, replyTo: m.replyTo }))}
              team={team}
              meta={{ labels: labels.map((l) => ({ id: l.id, name: l.name, color: l.color })), selected: cmeta.labelIds, fields: fields.map((f) => ({ id: f.id, name: f.name, kind: f.kind, options: f.options })), values: cmeta.values }}
              queues={queues.filter((x) => x.active).map((x) => ({ id: x.id, name: x.name }))}
              quick={quick}
              side={side}
              extras={extras ?? undefined}
              tools={tools ?? undefined}
              transcripts={transcripts}
              canTranscribe={canTranscribe}
              templates={templates.map((t) => ({ id: t.id, name: t.name, language: t.language, body: t.body, variableCount: t.variableCount }))}
            />
          ) : (
            <div className="wa-wallpaper flex h-full w-full items-center justify-center p-8">
              <div className="max-w-sm rounded-2xl border border-border bg-surface px-8 py-7 text-center shadow-sm">
                <MessageSquare className="mx-auto mb-3 size-6 text-primary-text" aria-hidden />
                <h2 className="text-lg font-semibold">Abra uma conversa</h2>
                <p className="mt-1 text-sm text-muted">Selecione um contato na lista para ver as mensagens e os dados do atendimento.</p>
                {filter !== "waiting" ? <Link href={qs({ f: "waiting" })} className="mt-4 inline-block text-sm font-medium text-primary-text hover:underline">Ver conversas sem resposta</Link> : null}
              </div>
            </div>
          )}
        </section>
      </div>
    </div>
  );
}
