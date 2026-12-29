import { LifecycleAccountForm } from "@/modules/whatsapp/operations-ui";
import type { Metadata } from "next";
import Link from "next/link";
import { AccessDenied } from "@/components/layout/access-denied";
import { PageHeader } from "@/components/layout/page-header";
import { SettingsNav } from "@/components/layout/settings-nav";
import { SETTINGS_ITEMS } from "@/config/settings";
import { Alert } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { buttonVariants } from "@/components/ui/button";
import { Card, CardBody, CardHeader } from "@/components/ui/card";
import { TabsNav } from "@/components/ui/tabs-nav";
import { plural } from "@/lib/format/plural";
import { formatWaId } from "@/lib/whatsapp/phone";
import { can, type TenantContext } from "@/server/context";
import { requireTenant } from "@/server/session";
import { CopyProposalButton } from "@/modules/crm/copy-button";
import { getAccount, listQuickReplies, listTemplatesLocal, webhookConfigured, whatsappKeyAvailable } from "@/server/services/whatsapp-account.service";
import { listAgents, listQueues, listTeamsForQueues } from "@/server/services/chat-queue.service";
import { getBot } from "@/server/services/chat-bot.service";
import { BotPanel } from "@/modules/whatsapp/bot-ui";
import { SwitchesPanel } from "@/modules/whatsapp/switches-ui";
import { SlaPanel } from "@/modules/whatsapp/sla-ui";
import { TriagePanel } from "@/modules/whatsapp/triage-ui";
import { getSla } from "@/server/services/chat-sla.service";
import { getSwitches } from "@/server/services/chat-switches.service";
import { BillingPanel } from "@/modules/whatsapp/billing-ui";
import { getBillingSettings, listBillingSends, listOptouts } from "@/server/services/chat-billing.service";
import { listAutomationRuns, listAutomations } from "@/server/services/chat-automation.service";
import { AutomationsPanel } from "@/modules/whatsapp/automations-ui";
import { listFields, listLabels } from "@/server/services/chat-meta.service";
import { listNumbers, MAX_NUMBERS } from "@/server/services/whatsapp-numbers.service";
import { getExtrasSettings, listForms } from "@/server/services/chat-extras.service";
import { ExtrasSettingsPanel, FormsPanel, NumbersPanel } from "@/modules/whatsapp/extras-ui";
import { CampaignsPanel, DialogsPanel, Extras40Switches, IntentsPanel, ToolsAdminPanel } from "@/modules/whatsapp/tools-ui";
import { listCampaigns } from "@/server/services/chat-campaigns.service";
import { listDialogRuns, listDialogs, listIntents } from "@/server/services/chat-dialogs.service";
import { listChatStatuses, listChecklists, listLibrary } from "@/server/services/chat-tools.service";
import { db } from "@/lib/db/client";
import { AntiFraudPanel } from "@/modules/whatsapp/antifraud-ui";
import { defaultWarning, getAntiFraud, REPLY_UNKNOWN, replyKnown } from "@/server/services/antifraud.service";
import { HistoryCsvImport } from "@/modules/whatsapp/history-import-ui";
import { DocumentReminderCard } from "@/modules/documents/request-ui";
import { getReminderSettings } from "@/server/services/document-request.service";
import { hasModule } from "@/server/services/org-security.service";
import { AccountActions, AwayForm, ConnectForm, FieldsPanel, LabelsPanel, QrConnect, QrPanel, QueuesPanel, QuickReplies, SyncTemplates } from "@/modules/whatsapp/settings-ui";
import { Dobra, HashRedirect } from "@/modules/whatsapp/config-ui";

export const metadata: Metadata = { title: "Configurações do WhatsApp" };
export const dynamic = "force-dynamic";

const BASE = "/atendimento/configuracoes";
const ABAS = [
  { key: "inicio", label: "Início" },
  { key: "conexao", label: "Número do WhatsApp" },
  { key: "automaticas", label: "Mensagens automáticas" },
  { key: "equipe", label: "Quem atende" },
  { key: "prontas", label: "Respostas e etiquetas" },
  { key: "campanhas", label: "Campanhas" },
];
const DIAS = ["dom", "seg", "ter", "qua", "qui", "sex", "sáb"];

type Account = Awaited<ReturnType<typeof getAccount>>;
type Secao = { ctx: TenantContext; account: NonNullable<Account>; abre: (...ids: string[]) => boolean };

const options = <T extends { id: string; name: string }>(list: T[]) => list.map((x) => ({ id: x.id, name: x.name }));
const approved = <T extends { id: string; name: string; status: string }>(list: T[]) => list.filter((t) => t.status === "APPROVED").map((t) => ({ id: t.id, name: t.name }));
const onOff = (on: boolean, f = true) => (on ? (f ? "Ligada" : "Ligado") : f ? "Desligada" : "Desligado");

export default async function AtendimentoConfigPage({ searchParams }: { searchParams: Promise<{ aba?: string; abrir?: string }> }) {
  const { ctx } = await requireTenant();
  if (!can(ctx, "whatsapp:manage")) return <AccessDenied />;
  const { aba: pedida, abrir } = await searchParams;
  const aba = ABAS.some((a) => a.key === pedida) ? pedida! : "inicio";
  const abertos = String(abrir ?? "").split(",");
  const abre = (...ids: string[]) => ids.some((id) => abertos.includes(id));
  const account = await getAccount(ctx);
  const keyOk = whatsappKeyAvailable();
  const hookOk = webhookConfigured();
  return (
    <div className="mx-auto max-w-5xl space-y-5" data-testid="wa-config">
      <SettingsNav items={SETTINGS_ITEMS} />
      <PageHeader title="Configurações do WhatsApp" description="Escolha um assunto. Nada é enviado ao cliente sem você ligar." actions={<Link className="text-sm underline" href="/atendimento">Voltar às conversas</Link>} />
      <TabsNav base={BASE} current={aba} tabs={ABAS} wrap />
      <HashRedirect atual={aba} />
      {(aba === "inicio" || aba === "conexao") && (!keyOk || (!hookOk && account?.provider !== "QR")) ? (
        <Alert tone="warning">
          <p>Ainda não dá para {!keyOk ? "conectar um número" : "receber mensagens"}. Falta uma etapa da instalação.</p>
          <Link href="/ajuda" className={`${buttonVariants({ size: "sm", variant: "secondary" })} mt-2`}>Pedir ajuda</Link>
          <details className="mt-2 text-xs"><summary className="cursor-pointer">Detalhe técnico (para o administrador do sistema)</summary>
            {!keyOk ? <p className="mt-1">Falta a variável CERT_ENCRYPTION_KEY (chave do cofre): sem ela o token não é guardado com segurança.</p> : null}
            {!hookOk && account?.provider !== "QR" ? <p className="mt-1">Faltam as variáveis WHATSAPP_APP_SECRET e WHATSAPP_VERIFY_TOKEN (16+ caracteres) para receber mensagens da Meta. Nada é simulado.</p> : null}
          </details>
        </Alert>
      ) : null}
      {/* key: trocar de aba não reaproveita o aberto/fechado dos cartões */}
      <div key={aba} className="space-y-5">
        {aba === "inicio" ? <Inicio ctx={ctx} account={account} />
          : aba === "conexao" ? <Conexao ctx={ctx} account={account} keyOk={keyOk} abre={abre} />
          : !account ? <Alert tone="info">Conecte o número primeiro. <Link className="underline" href={`${BASE}?aba=conexao`}>Ir para Número do WhatsApp</Link></Alert>
          : aba === "automaticas" ? <Automaticas ctx={ctx} account={account} abre={abre} />
          : aba === "equipe" ? <Equipe ctx={ctx} account={account} abre={abre} />
          : aba === "prontas" ? <Prontas ctx={ctx} account={account} abre={abre} />
          : <Campanhas ctx={ctx} account={account} abre={abre} />}
      </div>
    </div>
  );
}

async function Inicio({ ctx, account }: { ctx: TenantContext; account: Account }) {
  const [queues, agents, switches, quick, sla] = account ? await Promise.all([listQueues(ctx), listAgents(ctx), getSwitches(ctx), listQuickReplies(ctx), getSla(ctx)]) : [null, null, null, null, null];
  const [reminder, dialogs, antiFraud, extras] = account ? await Promise.all([getReminderSettings(ctx), listDialogs(ctx), getAntiFraud(ctx), getExtrasSettings(ctx)]) : [null, null, null, null];
  const isQr = account?.provider === "QR";
  const conectado = !!account && account.enabled && (!isQr || account.qrState === "CONNECTED");
  const padrao = queues?.some((q) => q.active && q.isDefault);
  const linhas: { titulo: string; pronto?: boolean; opcional?: boolean; frase: string; href: string }[] = [
    { titulo: "Conectar o número", pronto: conectado, frase: conectado ? `Conectado: ${isQr ? (account.qrPhone ? `+${account.qrPhone}` : account.label) : (account.displayPhone ?? account.label)}` : account ? "Desligado ou desconectado" : "Nenhum número conectado", href: "?aba=conexao" },
    { titulo: "Horário e mensagem de ausência", pronto: account?.awayEnabled, frase: !account ? "" : account.awayEnabled ? `Responde fora de ${account.openFrom}–${account.openUntil}` : account.awayMessage ? "Desligada" : "Sem mensagem escrita", href: "?aba=automaticas&abrir=ausencia" },
    { titulo: "Quem atende", pronto: padrao, frase: !queues || !agents ? "" : padrao ? `${queues.length} ${plural(queues.length, "fila", "filas")}, ${agents.length} ${plural(agents.length, "atendente", "atendentes")}` : "Nenhuma fila padrão", href: "?aba=equipe&abrir=filas" },
    { titulo: "Respostas rápidas", pronto: !!quick?.length, frase: !quick ? "" : quick.length ? `${quick.length} ${plural(quick.length, "pronta", "prontas")}` : "Nenhuma ainda", href: "?aba=prontas&abrir=respostas" },
    { titulo: "Aviso de cliente sem resposta", pronto: sla?.enabled, opcional: true, frase: !sla ? "" : sla.enabled ? `Avisa após ${sla.minutes} min` : "Desligado", href: "?aba=equipe&abrir=demora" },
  ];
  const sozinho = switches ? [switches.billing.enabled && "cobrança", switches.bot.enabled && "menu de opções", switches.away.enabled && "ausência", switches.automations.active > 0 && "automações", reminder?.enabled && "cobrança de documentos", dialogs?.some((d) => d.active) && "avisos programados", antiFraud?.warnOnCharges && "aviso antigolpe", extras?.intentsEnabled && "respostas por assunto", extras?.campaignsEnabled && "campanhas", extras?.scheduledEnabled && "mensagens agendadas", extras?.npsEnabled && extras.npsAutoOnClose && "pesquisa de satisfação"].filter(Boolean) : [];
  return (
    <>
      <Card>
        <CardHeader title="Primeiro dia" />
        <ul className="divide-y divide-border/70">
          {linhas.map((l, i) => (
            <li key={l.titulo} className="flex flex-wrap items-center justify-between gap-3 px-5 py-3 text-sm">
              <div className="min-w-0 flex-1 basis-56"><div className="font-medium">{l.titulo}</div><p className="text-xs text-muted">{account || i === 0 ? l.frase : "Depois de conectar"}</p></div>
              {account || i === 0 ? (
                <div className="flex items-center gap-2">
                  <Badge tone={l.pronto ? "success" : l.opcional ? "neutral" : "warning"}>{l.pronto ? "Pronto" : l.opcional ? "Opcional" : "Falta"}</Badge>
                  <Link href={`${BASE}${l.href}`} className={buttonVariants({ size: "sm", variant: "secondary" })} aria-label={`Ajustar: ${l.titulo}`}>Ajustar</Link>
                </div>
              ) : null}
            </li>
          ))}
        </ul>
      </Card>
      {switches ? <p className="text-sm text-muted">Enviando sozinho agora: {sozinho.join(", ") || "nada"}. <Link className="underline" href={`${BASE}?aba=automaticas`}>Ver</Link></p> : null}
    </>
  );
}

async function Conexao({ ctx, account, keyOk, abre }: { ctx: TenantContext; account: Account; keyOk: boolean; abre: Secao["abre"] }) {
  const numbers = account ? await listNumbers(ctx) : [];
  const webhookUrl = process.env.APP_URL ? `${process.env.APP_URL.replace(/\/$/, "")}/api/whatsapp/webhook` : null;
  const isQr = account?.provider === "QR";
  return (
    <>
      <Card id="chat-conexao" className="scroll-mt-5">
        <CardHeader title="Número conectado" action={account ? (account.enabled ? <Badge tone="success">Ligado</Badge> : <Badge tone="warning">Desligado</Badge>) : <Badge tone="warning">Não conectado</Badge>} />
        <CardBody className="space-y-4 text-sm">
          {account ? (
            <p>
              <Badge tone={isQr ? "warning" : "success"}>{isQr ? "QR-Code (não oficial)" : "API oficial da Meta"}</Badge>{" "}
              {isQr ? `${account.label}${account.qrPhone ? ` · +${account.qrPhone}` : ""}` : `${account.displayPhone ?? account.label} · ID ${account.phoneNumberId}`}
              {account.lastMessage && !isQr ? ` · ${account.lastMessage}` : ""}
            </p>
          ) : <p>Escolha como conectar o número do escritório. Conectar exige verificação em duas etapas ativa na sua conta.</p>}
          {isQr ? <QrPanel /> : null}
          {account && !account.enabled ? <AccountActions enabled={false} /> : null}
        </CardBody>
      </Card>
      {keyOk ? (
        <>
          <Dobra id="meta" title="Conectar pela conta da Meta (recomendado)" resumo="Sem risco de bloqueio; precisa de conta na Meta" badge={!isQr && account ? <Badge tone="success">Em uso</Badge> : undefined} abrir={abre("meta")}>
            <p>Recomendada: sem risco de banimento, com modelos aprovados e janela de 24 horas. Exige uma conta na Meta (API de Nuvem do WhatsApp).</p>
            <ConnectForm connected={!!account && !isQr} />
            <details>
              <summary className="cursor-pointer text-xs">Dados para o suporte</summary>
              <Alert tone="info" className="mt-2">
                {webhookUrl ? (
                  <span className="flex flex-col items-start gap-2">
                    <span>No painel da Meta, cole este endereço em “Webhook”, informe o token de verificação (peça ao suporte) e assine o campo <code>messages</code>.</span>
                    <code className="break-all select-all">{webhookUrl}</code>
                    <CopyProposalButton text={webhookUrl} />
                  </span>
                ) : "Peça ao suporte para conectar o número pela Meta."}
              </Alert>
            </details>
          </Dobra>
          <Dobra id="qr" title="Conectar pelo celular (ler QR-Code)" resumo="Não oficial; o número pode ser bloqueado" badge={isQr ? <Badge tone="warning">Em uso</Badge> : undefined} abrir={abre("qr")}>
            <p>Conecta o WhatsApp comum do celular lendo um QR-Code, sem conta na Meta. Não é oficial e traz risco de banimento.</p>
            {!isQr ? <QrConnect connected={!!account} label={account?.label} /> : <p className="text-muted">Esta é a conexão atual. Para trocar para a API oficial, preencha os dados da Meta acima.</p>}
          </Dobra>
        </>
      ) : null}
      {account ? (
        <>
          <Dobra id="numeros" title="Outros números do escritório" resumo={`${numbers.length} de ${MAX_NUMBERS}. Cada conversa fica no número que a recebeu.`} abrir={abre("numeros")}>
            <NumbersPanel numbers={numbers.map((n) => ({ id: n.id, label: n.label, provider: n.provider, isPrimary: n.isPrimary, enabled: n.enabled, phone: n.phone, qrState: n.qrState, conversations: n.conversations }))} max={MAX_NUMBERS} />
          </Dobra>
          <Dobra id="chat-importacao" title="Trazer conversas antigas" resumo="De uma planilha ou do ChatGuru" abrir={abre("importacao", "chat-importacao")}>
            <HistoryCsvImport numbers={numbers.map((n) => ({ id: n.id, label: n.label, phone: n.phone, provider: n.provider }))} />
          </Dobra>
          {account.enabled ? (
            <Dobra id="perigo" title="Desligar ou remover este número" resumo="Remover apaga as conversas" abrir={abre("perigo")}>
              <AccountActions enabled />
            </Dobra>
          ) : null}
        </>
      ) : null}
    </>
  );
}

async function Automaticas({ ctx, account, abre }: Secao) {
  const [switches, bot, labels, fields, queues, agents, billing, billingSends, optouts, templates, reminder, dialogs, dialogRuns, antiFraud, extras] = await Promise.all([
    getSwitches(ctx), getBot(ctx), listLabels(ctx), listFields(ctx), listQueues(ctx), listAgents(ctx), getBillingSettings(ctx), listBillingSends(ctx), listOptouts(ctx),
    listTemplatesLocal(ctx, false), getReminderSettings(ctx), listDialogs(ctx), listDialogRuns(ctx, 15), getAntiFraud(ctx), getExtrasSettings(ctx),
  ]);
  const ligados = dialogs.filter((d) => d.active).length;
  const opcoes = bot?.options.length ?? 0;
  return (
    <>
      <Card id="chat-automacoes" className="scroll-mt-5">
        <CardHeader title="Ligar e desligar" />
        <CardBody><SwitchesPanel sw={switches} /></CardBody>
      </Card>
      <Dobra id="ausencia" title="Horário e mensagem de ausência" resumo={`${account.openDays.map((d) => DIAS[d]).join(", ") || "Nenhum dia"}, ${account.openFrom}–${account.openUntil}. ${onOff(account.awayEnabled)}`} abrir={abre("ausencia")}>
        <AwayForm initial={{ awayEnabled: account.awayEnabled, awayMessage: account.awayMessage ?? "", openFrom: account.openFrom, openUntil: account.openUntil, openDays: account.openDays }} />
      </Dobra>
      <Dobra id="menu" title="Menu de opções para quem chega" resumo={opcoes ? `${opcoes} ${plural(opcoes, "opção", "opções")}. ${onOff(!!bot?.enabled, false)}` : "Ainda não montado"} abrir={abre("menu")}>
        <BotPanel
          bot={bot}
          labels={options(labels)}
          queues={options(queues.filter((q) => q.active))}
          agents={options(agents)}
          fields={options(fields.filter((f) => f.active))}
        />
      </Dobra>
      <Dobra id="cobranca" title="Lembrar parcelas de honorários" resumo={onOff(billing.enabled)} abrir={abre("cobranca")}>
        <BillingPanel
          settings={billing}
          templates={templates.map((t) => ({ id: t.id, name: t.name, language: t.language, variableCount: t.variableCount }))}
          sends={billingSends.map((s) => ({ ...s, createdAt: s.createdAt.toISOString() }))}
          optouts={optouts.map((o) => ({ ...o, createdAt: o.createdAt.toISOString() }))}
        />
      </Dobra>
      <Dobra id="lembrete" title="Cobrar documentos que faltam" resumo={reminder.enabled ? `Ligado, a cada ${reminder.intervalDays} ${plural(reminder.intervalDays, "dia", "dias")}` : "Desligado"} abrir={abre("lembrete")}>
        <div className="-m-5 [&>div]:border-0"><DocumentReminderCard settings={reminder} templates={templates.filter((t) => t.status === "APPROVED" && t.variableCount <= 3).map((t) => ({ id: t.id, name: t.name }))} /></div>
      </Dobra>
      <Dobra id="datas" title="Aniversário, audiência e outros avisos" resumo={`${ligados} ${plural(ligados, "ligado", "ligados")} de ${dialogs.length}`} abrir={abre("datas")}>
        <DialogsPanel dialogs={dialogs.map((d) => ({ id: d.id, kind: d.kind, name: d.name, active: d.active, text: d.text, templateId: d.templateId, config: (d.config ?? {}) as Record<string, unknown> }))} templates={approved(templates)} runs={dialogRuns.map((r) => ({ id: r.id, status: r.status, message: r.message, createdAt: r.createdAt.toISOString() }))} />
      </Dobra>
      <Dobra id="pesquisa" title="Agendar mensagens e pesquisa de satisfação" resumo={`Agendar: ${extras.scheduledEnabled ? "sim" : "não"} · Pesquisa: ${extras.npsEnabled ? "sim" : "não"}`} abrir={abre("pesquisa")}>
        <ExtrasSettingsPanel s={extras} />
      </Dobra>
      <Dobra id="chat-antigolpe" title="Proteção contra golpe do falso advogado" resumo={onOff(antiFraud.verifyEnabled || antiFraud.warnOnCharges)} abrir={abre("antigolpe", "chat-antigolpe")}>
        <p className="text-muted">Confere chave Pix, Copia e Cola e telefone que o cliente receber. Tudo nasce desligado.</p>
        <AntiFraudPanel view={{ ...antiFraud, checks: antiFraud.checks.map((c) => ({ ...c, createdAt: c.createdAt.toISOString() })), replies: { unknown: REPLY_UNKNOWN, known: replyKnown(["os dados enviados (tipo e final)"]), warning: defaultWarning(antiFraud.verifyEnabled && antiFraud.autoReply) } }} />
      </Dobra>
      <Dobra id="avancado" title="Avançado" resumo="Encerrar conversas paradas, transcrever áudios e mais" abrir={abre("avancado")}>
        <Extras40Switches s={{ archiveEnabled: extras.archiveEnabled, archiveDays: extras.archiveDays, npsAutoOnClose: extras.npsAutoOnClose, campaignsEnabled: extras.campaignsEnabled, delegateEnabled: extras.delegateEnabled, intentsEnabled: extras.intentsEnabled, transcribeEnabled: extras.transcribeEnabled }} />
      </Dobra>
    </>
  );
}

async function Equipe({ ctx, abre }: Secao) {
  const [queues, teams, agents, sla, labels, numbers, automations, runs, intents] = await Promise.all([
    listQueues(ctx), listTeamsForQueues(ctx), listAgents(ctx), getSla(ctx), listLabels(ctx), listNumbers(ctx), listAutomations(ctx), listAutomationRuns(ctx), listIntents(ctx),
  ]);
  const ativas = options(queues.filter((q) => q.active));
  const padrao = queues.find((q) => q.isDefault);
  return (
    <>
      <Dobra id="chat-equipe" title="Filas e quem recebe cada conversa" resumo={`${queues.length} ${plural(queues.length, "fila", "filas")}${padrao ? `. Padrão: ${padrao.name}` : ""}`} abrir={abre("filas", "chat-equipe")}>
        <QueuesPanel queues={queues} teams={teams} agents={agents} />
      </Dobra>
      <Dobra id="demora" title="Avisar a equipe quando o cliente fica sem resposta" resumo={sla.enabled ? `Depois de ${sla.minutes} min` : "Desligado"} abrir={abre("demora")}>
        <SlaPanel sla={{ ...sla, recent: sla.recent.map((r) => ({ id: r.id, at: r.at.toISOString(), recipients: r.recipients, who: r.who, conversationId: r.conversationId })) }} agents={options(agents)} />
      </Dobra>
      <Dobra id="avancado" title="Avançado: encaminhar por assunto" abrir={abre("avancado", "triagem", "automacoes", "assuntos", "rotina", "chat-rotina")}>
        <p>Para começar, use o <Link className="underline" href={`${BASE}?aba=automaticas&abrir=menu`}>menu de opções (Mensagens automáticas)</Link>.</p>
        <Dobra id="triagem" title="Regras prontas por área" resumo="Encaminha quando o cliente escrever certas palavras" abrir={abre("triagem")}>
          <TriagePanel queues={ativas} agents={options(agents)} existing={automations.filter((a) => a.name.startsWith("Triagem: ")).map((a) => a.name.replace("Triagem: ", ""))} />
        </Dobra>
        <Dobra id="automacoes" title="Quando acontecer X, fazer Y" resumo={`${automations.filter((a) => a.active).length} de ${automations.length} ligadas`} abrir={abre("automacoes")}>
          <AutomationsPanel
            automations={automations}
            labels={options(labels)}
            queues={ativas}
            agents={options(agents)}
            runs={runs.map((r) => ({ id: r.id, status: r.status, message: r.message, createdAt: r.createdAt.toISOString(), automation: r.automation.name, who: r.conversation.client?.name ?? r.conversation.contactName ?? formatWaId(r.conversation.waId) }))}
          />
        </Dobra>
        <Dobra id="assuntos" title="Reconhecer o assunto por palavras" resumo={`${intents.length} ${plural(intents.length, "cadastrado", "cadastrados")}. Precisa estar ligado em Mensagens automáticas › Avançado`} abrir={abre("assuntos")}>
          <IntentsPanel intents={intents.map((i) => ({ id: i.id, name: i.name, active: i.active, threshold: i.threshold, terms: (Array.isArray(i.terms) ? i.terms : []) as { term: string; weight: number }[], actionsCount: Array.isArray(i.actions) ? i.actions.length : 0 }))} labels={options(labels)} agents={options(agents)} queues={ativas} />
        </Dobra>
        <Dobra id="chat-rotina" title="Quando a situação muda sozinha" resumo="Por número" abrir={abre("rotina", "chat-rotina")}>
          {numbers.map((n) => <LifecycleAccountForm key={n.id} account={n} />)}
        </Dobra>
      </Dobra>
    </>
  );
}

async function Prontas({ ctx, account, abre }: Secao) {
  const [quick, templates, labels, fields, forms, statuses, checklists, library] = await Promise.all([
    listQuickReplies(ctx), listTemplatesLocal(ctx, false), listLabels(ctx), listFields(ctx), listForms(ctx), listChatStatuses(ctx), listChecklists(ctx), listLibrary(ctx),
  ]);
  const isQr = account.provider === "QR";
  const aprovadas = approved(templates).length;
  return (
    <>
      <Dobra id="respostas" title="Respostas rápidas" resumo={`${quick.length} ${plural(quick.length, "pronta", "prontas")} (digite / na conversa)`} abrir={abre("respostas")}>
        <QuickReplies items={quick} />
      </Dobra>
      <Dobra id="etiquetas" title="Etiquetas coloridas" resumo={`${labels.length} ${plural(labels.length, "criada", "criadas")}`} abrir={abre("etiquetas")}>
        <LabelsPanel labels={labels} />
      </Dobra>
      <Dobra id="chat-modelos" title="Mensagens aprovadas pela Meta" resumo={isQr ? "Não se aplica ao QR-Code" : `${aprovadas} ${plural(aprovadas, "aprovada", "aprovadas")}`} abrir={abre("modelos", "chat-modelos")}>
        {isQr ? <p>Na conexão por QR-Code não há modelos nem janela de 24 horas: escreva normalmente.</p> : <>
          <p>Só modelos aprovados pela Meta podem iniciar conversa ou responder depois de 24 horas sem mensagem do cliente. Crie e aprove os modelos no painel da Meta e sincronize aqui.</p>
          <SyncTemplates />
          {templates.map((t) => (
            <div key={t.id} className="rounded-md border border-border p-2"><div className="font-medium">{t.name} ({t.language}) <Badge tone={t.status === "APPROVED" ? "success" : "neutral"}>{({ APPROVED: "Aprovado", PENDING: "Em análise", IN_APPEAL: "Em análise", REJECTED: "Recusado", PAUSED: "Pausado", DISABLED: "Desativado" } as Record<string, string>)[t.status] ?? t.status}</Badge></div><p className="whitespace-pre-wrap text-xs text-muted">{t.body}</p></div>
          ))}
        </>}
      </Dobra>
      <Dobra id="materiais" title="Pacotes de etiquetas, situações, listas e arquivos" resumo="Ferramentas para o atendimento do dia a dia" abrir={abre("materiais")}>
        <ToolsAdminPanel d={{ statuses: statuses.map((x) => ({ id: x.id, name: x.name, color: x.color })), checklists: checklists.map((x) => ({ id: x.id, title: x.title, items: x.items })), library: library.map((x) => ({ id: x.id, title: x.title, fileName: x.fileName, sizeBytes: x.sizeBytes })) }} />
      </Dobra>
      <Dobra id="avancado" title="Avançado" abrir={abre("avancado", "campos", "formularios", "chat-conteudo")}>
        <Dobra id="campos" title="Informações extras do cliente" resumo="Preenchidas na conversa e encontradas na busca" abrir={abre("campos")}>
          <FieldsPanel fields={fields} />
        </Dobra>
        <Dobra id="chat-conteudo" title="Formulários de atendimento" resumo="Usam as informações extras do cliente" abrir={abre("formularios", "chat-conteudo")}>
          <FormsPanel forms={forms.map((f) => ({ id: f.id, name: f.name, active: f.active, fields: f.fields.map((x) => ({ fieldId: x.fieldId, name: x.name, required: x.required })) }))} fields={options(fields.filter((f) => f.active))} />
        </Dobra>
      </Dobra>
    </>
  );
}

async function Campanhas({ ctx, account }: Secao) {
  const [extras, on, templates] = await Promise.all([getExtrasSettings(ctx), hasModule(ctx.organizationId, "campanhas"), listTemplatesLocal(ctx, false)]);
  const [campaigns, clients] = on ? await Promise.all([listCampaigns(ctx), can(ctx, "clients:read") ? db.client.findMany({ where: { organizationId: ctx.organizationId, deletedAt: null, phone: { not: null } }, orderBy: { name: "asc" }, select: { id: true, name: true }, take: 100 }) : Promise.resolve([])]) : [[], []];
  return (
    <Card id="chat-campanhas" className="scroll-mt-5">
      <CardHeader title="Campanhas em massa" description="Envio controlado: rascunho, aprovação humana e envio gradual." />
      <CardBody className="space-y-3">
        {on ? (
          <>
            {!extras.campaignsEnabled ? <Alert tone="info">Para enviar, a chave de campanhas precisa estar ligada em <Link className="underline" href={`${BASE}?aba=automaticas&abrir=avancado`}>Mensagens automáticas › Avançado</Link>.</Alert> : null}
            <CampaignsPanel campaigns={campaigns.map((c) => ({ id: c.id, name: c.name, status: c.status, text: c.text, createdAt: c.createdAt.toISOString(), counts: c.counts }))} clients={clients} templates={approved(templates)} enabled={extras.campaignsEnabled} canApprove={can(ctx, "whatsapp:manage")} isMeta={account.provider !== "QR"} />
          </>
        ) : <Alert tone="info">O módulo “Campanhas em massa” não está incluído no plano do escritório.</Alert>}
      </CardBody>
    </Card>
  );
}
