import { BOX_AVAILABLE, isBoxPermission, isBoxEvent } from "@/lib/box-retirement";
import { formatDateTime } from "@/lib/dates/format";
import type { Metadata } from "next";
import Link from "next/link";
import { AccessDenied } from "@/components/layout/access-denied";
import { PageHeader } from "@/components/layout/page-header";
import { SettingsNav } from "@/components/layout/settings-nav";
import { SETTINGS_ITEMS } from "@/config/settings";
import { Alert } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Card, CardBody, CardHeader } from "@/components/ui/card";
import { MonitorClientsButton, MonitorForm, MonitorList } from "@/modules/djen/djen-ui";
import { monitorView } from "@/modules/djen/view";
import { listMonitors } from "@/server/services/djen.service";
import { EscalationDaysForm } from "@/modules/judicial/notice-followup-ui";
import { escalationDays } from "@/server/services/notice-followup.service";
import { listActiveMembers } from "@/server/services/members";
import { listTeams } from "@/server/services/inbox-flow.service";
import { UFS } from "@/lib/mni/tribunals";
import { OfficialTargetsForm, ConnectionForm, ConnectionList } from "@/modules/mni/mni-ui";
import { listTribunals } from "@/lib/mni/tribunals";
import { listCertificates, vaultAvailable } from "@/server/services/certificate.service";
import { listConnections } from "@/server/services/mni.service";
import { DatajudTest, DatajudToggle } from "@/modules/organizations/datajud-toggle";
import { ApiKeyForm, ApiKeyList } from "@/modules/api-keys/api-keys-ui";
import { API_SCOPES, listApiKeys } from "@/server/services/apikey.service";
import { subscriptionLabel, webhookCatalog, WILDCARD_ALL } from "@/lib/webhooks/events";
import { WebhookForm, WebhookList } from "@/modules/webhooks/webhooks-ui";
import { listWebhooks, recentDeliveries, webhooksAvailable, WEBHOOK_EVENTS } from "@/server/services/webhook.service";
import { db } from "@/lib/db/client";
import { LegalMailKeyForm } from "@/modules/legalmail/setup";
import { canSyncLegalMailHistory, isLegalMailHistoryOffice } from "@/server/legalmail-access";
import { can } from "@/server/context";
import { datajudStatus } from "@/server/services/datajud.service";
import { officeImportStatus } from "@/server/services/office-import.service";
import { getDossierLoadStatus } from "@/server/services/dossier-load.service";
import { DossierLoadPanel, DriveAutoSyncPanel, DriveSettingsPanel, OfficeImportPanel } from "@/modules/google/google-ui";
import { getDriveAutoSyncStatus, getDriveSettings } from "@/server/services/google-drive.service";
import { requireTenant } from "@/server/session";
import { getTjspEprocRuntimeStatus } from "@/server/services/box-runtime.service";

export const metadata: Metadata = { title: "Integrações" };

export default async function IntegrationsPage({ searchParams }: { searchParams: Promise<{ google?: string; msg?: string }> }) {
  const { ctx } = await requireTenant();
  const canManageIntegrations = can(ctx, "integrations:manage");
  const canManagePublications = canManageIntegrations || can(ctx, "cases:write");
  if (!canManageIntegrations && !canManagePublications) return <AccessDenied />;
  const sp = await searchParams;
  if (!canManageIntegrations) {
    const [monitors, datajud, people] = await Promise.all([listMonitors(ctx), datajudStatus(ctx), listActiveMembers(ctx)]);
    return (
      <div className="mx-auto max-w-3xl space-y-4">
        <PageHeader title="Integrações" description="Configure as fontes públicas usadas nos processos do escritório." />
        <Card>
          <CardHeader title="DJEN — monitoramento de publicações" description="Monitore por OAB, por nome (pessoa física ou jurídica) ou por CPF/CNPJ." action={monitors.some((m) => m.enabled) ? <Badge tone="success">Monitoramento ativo</Badge> : <Badge tone="warning">Sem monitoramento ativo</Badge>} />
          <CardBody className="space-y-4 text-sm">
            <p>Monitore pela OAB do advogado, pelo nome de uma parte ou pelo CPF/CNPJ. O sistema consulta o Diário de Justiça Eletrônico Nacional (fonte pública, sem senha nem certificado) automaticamente a cada 30 minutos; “Verificar agora” busca na hora. As publicações aparecem em Publicações e na ficha do processo correspondente. Em “Configurar”: tribunais, filtros contra homônimos, quem recebe aviso e descarte de duplicadas.</p>
            <MonitorList items={monitors.map(monitorView)} people={people.map((u) => ({ id: u.id, name: u.name }))} />
            <MonitorClientsButton />
            <MonitorForm ufs={UFS} />
          </CardBody>
        </Card>
        <Card>
          <CardHeader title="DataJud (CNJ)" action={datajud.keyConfigured && datajud.orgEnabled ? <Badge tone="info">Consulta habilitada</Badge> : <Badge tone="warning">Aguardando configuração</Badge>} />
          <CardBody className="text-sm text-muted">O DataJud consulta andamentos pelo número CNJ de cada processo. A chave e a ativação são gerenciadas por um administrador em Integrações.</CardBody>
        </Card>
      </div>
    );
  }
  const drive = await getDriveSettings(ctx);
  const driveAuto = drive.connected ? await getDriveAutoSyncStatus(ctx) : null;
  const dossiers = drive.enabled && ctx.isOwner ? await getDossierLoadStatus(ctx) : null;
  const office = drive.enabled && ctx.isOwner ? await officeImportStatus(ctx) : null;
  const s = await datajudStatus(ctx);
  // Box 3.0: DJEN é fonte pública (consulta por OAB/UF), independente do Box autenticado retirado (BOX_AVAILABLE).
  const monitors = await listMonitors(ctx);
  // A área de integrações também mantém DataJud/DJEN públicos quando o Box está retirado.
  // As opções de distribuição pertencem à Entrada, cujas permissões são bloqueadas com o Box;
  // não chame listTeams (que exige inbox:read) nem carregue destinatários nessa situação.
  const [rcvMembers, rcvTeams] = BOX_AVAILABLE ? await Promise.all([listActiveMembers(ctx), listTeams(ctx)]) : [[], []];
  const people = BOX_AVAILABLE ? rcvMembers : await listActiveMembers(ctx);
  const tribunals = listTribunals();
  const names = new Map(tribunals.map((t) => [t.jtr, t.label]));
  const vault = vaultAvailable();
  const [conns, certs] = await Promise.all([BOX_AVAILABLE ? listConnections(ctx) : Promise.resolve([]), BOX_AVAILABLE && vault && can(ctx, "certificates:manage") ? listCertificates(ctx) : Promise.resolve([])]);
  const usableCerts = certs.filter((c) => c.status === "ACTIVE" || c.status === "EXPIRING").map((c) => ({ id: c.id, label: c.label }));
  const apiKeys = await listApiKeys(ctx);
  const scopeLabels = Object.fromEntries(Object.entries(API_SCOPES).map(([k, v]) => [k, v.label]));
  const legalMailOffice = await isLegalMailHistoryOffice(ctx.organizationId);
  const legalMailAllowed = legalMailOffice && await canSyncLegalMailHistory(ctx);
  const [legalMailStatus] = legalMailAllowed ? await db.$queryRaw<{ configured: boolean }[]>`
    SELECT api_key_enc IS NOT NULL AS configured FROM legalmail_pilot
    WHERE singleton AND organization_id = ${ctx.organizationId}::uuid
  ` : [];
  const scopeOptions = Object.entries(API_SCOPES).filter(([key, v]) => key !== "legalmail:ingest" && (BOX_AVAILABLE || (!key.startsWith("pje:") && !isBoxPermission(v.permission)))).map(([key, v]) => ({ key, label: v.label, allowed: can(ctx, v.permission) }));
  const [hooks, deliveries] = await Promise.all([listWebhooks(ctx), recentDeliveries(ctx)]);
  const tjspEprocRuntime = await getTjspEprocRuntimeStatus(ctx);
  const eventGroups = webhookCatalog((t) => BOX_AVAILABLE || !isBoxEvent(t));
  const eventLabels: Record<string, string> = { ...WEBHOOK_EVENTS, ping: "Teste", [WILDCARD_ALL]: subscriptionLabel(WILDCARD_ALL), ...Object.fromEntries(eventGroups.map((g) => [g.wildcard, subscriptionLabel(g.wildcard)])) };
  const active = s.keyConfigured && s.orgEnabled;
  return (
    <div className="mx-auto max-w-3xl">
      <SettingsNav items={SETTINGS_ITEMS} />
      <PageHeader title="Integrações" description="Ligue aqui as ferramentas do escritório. Tudo começa desligado e só funciona depois que você autorizar." />
      <div className="space-y-4">
        {can(ctx, "ai:use") ? (
          <Card>
            <CardHeader title="Usar IA (Claude, ChatGPT)" description="Deixe o assistente de IA consultar o LegalOS. Próximo passo: abra a configuração e copie o endereço para o assistente." />
            <CardBody><Link className="text-sm font-medium text-primary-text underline" href="/integracoes/mcp">Configurar</Link></CardBody>
          </Card>
        ) : null}
        {sp.google === "ok" ? <Alert tone="success">Google conectado. Falta só ligar o Drive neste escritório.</Alert> : null}
        {sp.google === "erro" ? <Alert tone="error">Não foi possível conectar ao Google{sp.msg ? `: ${sp.msg.slice(0, 160)}` : "."}</Alert> : null}
        <Card>
          <CardHeader
            title="Robô do tribunal de São Paulo (TJSP)"
            action={tjspEprocRuntime.state === "READY" ? <Badge tone="success">Pronto</Badge> : tjspEprocRuntime.state === "OFFLINE" ? <Badge tone="danger">Fora do ar</Badge> : <Badge tone="warning">Falta configurar</Badge>}
          />
          <CardBody className="space-y-2 text-sm">
            {tjspEprocRuntime.runtime ? <>
              <p className="font-medium">{tjspEprocRuntime.runtime.label}</p>
              <p className="text-muted">Robô {tjspEprocRuntime.runtime.workerOnline ? "ligado" : "sem contato recente"} · acesso ao tribunal {tjspEprocRuntime.runtime.sessionState === "authenticated" ? "feito" : "precisa de atenção"} · envio automático {tjspEprocRuntime.runtime.automaticTransfer ? "ligado" : "desligado"}</p>
              <p className="text-xs text-muted">Último sinal: {formatDateTime(tjspEprocRuntime.runtime.lastHeartbeatAt, ctx.timezone)}{tjspEprocRuntime.runtime.lastSyncAt ? ` · última sincronização: ${formatDateTime(tjspEprocRuntime.runtime.lastSyncAt, ctx.timezone)}` : ""}</p>
            </> : <p className="text-muted">O robô que busca processos no TJSP ainda não está ligado neste escritório.</p>}
            {tjspEprocRuntime.state === "READY" ? <p className="text-xs text-muted">Tudo certo. O que o robô trouxer aparece dentro de cada processo.</p> : <p className="text-xs text-muted">Próximo passo: confira se o computador do robô está ligado e se o acesso ao tribunal continua válido. <Link href="/ajuda" className="underline">Ver ajuda</Link></p>}
          </CardBody>
        </Card>
        <Card>
          <CardHeader title="Google Drive / Docs (opcional)" action={drive.enabled ? <Badge tone="success">Ligado</Badge> : <Badge tone="warning">Desligado</Badge>} />
          <CardBody className="space-y-3 text-sm">
            <p>Os documentos vão sozinhos para o Drive do escritório, em pastas por cliente e processo.<br />O LegalOS só enxerga o que ele mesmo cria (para importar a pasta antiga, pede também leitura).<br />Processos sigilosos nunca são enviados.</p>
            <DriveSettingsPanel s={drive} />
            {driveAuto && drive.enabled ? <DriveAutoSyncPanel s={driveAuto} /> : null}
            {office ? <OfficeImportPanel s={office} /> : null}
            {dossiers ? <DossierLoadPanel s={dossiers} /> : null}
          </CardBody>
        </Card>
        <Card>
          <CardHeader title="DataJud (CNJ)" action={active ? <Badge tone="info">Consulta habilitada</Badge> : <Badge tone="warning">Desligada</Badge>} />
          <CardBody className="space-y-3 text-sm">
            <p>Importa os andamentos públicos de um processo a partir do número CNJ (Justiça Estadual, Federal, do Trabalho, Eleitoral, STJ e TST). Só o número do processo é enviado ao CNJ; processos sigilosos nunca são consultados. Cada andamento é importado uma única vez.</p>
            <p className="text-xs text-muted">Fonte: Conselho Nacional de Justiça (CNJ), Base Nacional de Dados do Poder Judiciário (DataJud). Habilitar a consulta não confirma a disponibilidade do CNJ.</p>
            <p className="text-xs" role="status">{s.lastTest ? `Último teste: ${formatDateTime(s.lastTest.at, ctx.timezone)} — ${s.lastTest.ok ? "autenticação aceita pelo CNJ" : ({ TIMEOUT: "tempo de resposta esgotado", NETWORK: "falha de conexão", AUTH: "acesso recusado (chave ou permissão)", RATE_LIMIT: "limite de consultas atingido", UNAVAILABLE: "serviço indisponível ou resposta incompleta", INVALID_RESPONSE: "resposta inválida" }[s.lastTest.reason ?? ""] ?? "não concluído")}.` : "Conexão ainda não testada com a chave atual."}</p>
            <DatajudTest />
            <DatajudToggle enabled={s.orgEnabled} />
          </CardBody>
        </Card>
        <Card>
          <CardHeader title="DJEN — monitoramento de publicações" action={monitors.some((m) => m.enabled) ? <Badge tone="success">Ativo</Badge> : <Badge tone="warning">Desligado</Badge>} />
          <CardBody className="space-y-4 text-sm">
            <p>Consulta a base pública do Diário de Justiça Eletrônico Nacional pela OAB do advogado, pelo nome de uma parte (pessoa física ou jurídica) ou pelo CPF/CNPJ, e mostra as publicações em Publicações, sem repetir. Não precisa de certificado nem de senha. A verificação é automática, a cada 30 minutos; “Verificar agora” busca na hora. Em “Configurar” você define os tribunais, filtros contra homônimos, quem recebe aviso e o descarte de duplicadas. Se o serviço público estiver indisponível, a tela informa a falha em vez de apresentar uma captura vazia como sucesso.</p>
            <MonitorList items={monitors.map(monitorView)} people={people.map((u) => ({ id: u.id, name: u.name }))} recipients={BOX_AVAILABLE ? { members: rcvMembers.map((u) => ({ id: u.id, name: u.name })), teams: rcvTeams.map((t) => ({ id: t.id, name: t.name })) } : undefined} />
            <MonitorClientsButton />
            <MonitorForm ufs={UFS} />
            {can(ctx, "organization:manage") ? <EscalationDaysForm limitDays={await escalationDays(ctx.organizationId)} /> : null}
          </CardBody>
        </Card>
        {BOX_AVAILABLE ? <>
        <details className="rounded-xl border border-border p-4">
          <summary className="cursor-pointer text-sm font-medium">Avançado: conexão oficial MNI (exige autorização do tribunal e liberação de IP)</summary>
          <div className="mt-4">
        <Card>
          <CardHeader title="Conexões de tribunais — MNI 2.2.2" action={conns.some((c) => c.enabled) ? <Badge tone="info">Habilitada (acesso não confirmado)</Badge> : <Badge tone="warning">Desligada</Badge>} />
          <CardBody className="space-y-4 text-sm">
            <p>Conexões de PJe, eproc, e-SAJ e PROJUDI que disponibilizem MNI 2.2.2. MNI 3.0 e webservices proprietários ainda exigem adaptadores específicos. Lista os avisos pendentes sem abrir o teor (abrir geraria ciência e abriria o prazo) e consulta movimentos de um processo. Ainda não foi validado contra um tribunal real: use primeiro um tribunal que tenha ambiente de homologação e confirme com ele o endereço e a forma de autenticação.</p>
            {!vault ? <Alert tone="warning">O cadastro de conexões ainda não está disponível. Fale com o suporte.</Alert> : null}
            {vault ? <OfficialTargetsForm certificates={usableCerts} /> : null}
            <ConnectionList items={conns.map((c) => ({ wsdlUrl: c.wsdlUrl, authProfile: c.authProfile, system: c.system, environment: c.environment, wsdlStatus: c.wsdlStatus, wsdlCheckedAt: c.wsdlCheckedAt?.toISOString() ?? null, wsdlOperations: c.wsdlOperations, id: c.id, label: c.label, jtr: c.jtr, tribunal: names.get(c.jtr) ?? c.jtr, endpointUrl: c.endpointUrl, authMode: c.authMode, certificateLabel: c.certificateLabel, enabled: c.enabled, lastSyncAt: c.lastSyncAt ? c.lastSyncAt.toISOString() : null, lastStatus: c.lastStatus, lastMessage: c.lastMessage, petitionTypes: c.petitionTypes }))} />
            {vault ? <ConnectionForm tribunals={tribunals.map((t) => ({ jtr: t.jtr, label: t.label }))} certificates={usableCerts} /> : null}
          </CardBody>
        </Card>
          </div>
        </details>
        </> : null}
        <Alert tone="info">Google Agenda, Gmail e envio de e-mail ficam para uma próxima etapa.</Alert>
        {legalMailOffice ? <Card>
          <CardHeader title="LegalMail — histórico de movimentações" action={<Badge tone="info">Sob demanda</Badge>} />
          <CardBody className="space-y-3 text-sm">
            {legalMailAllowed ? <LegalMailKeyForm configured={legalMailStatus?.configured ?? false} /> : null}
            <p>Com a chave salva, o botão “Importar histórico do LegalMail” aparece em cada processo com número CNJ válido e traz as movimentações já registradas no LegalMail. Cada consulta pode consumir saldo da sua conta LegalMail. Nada chega sozinho: não há webhook.</p>
          </CardBody>
        </Card> : null}
        <Card>
          <CardHeader title="API do LegalOS — chaves de acesso" action={apiKeys.some((k) => k.status === "ACTIVE") ? <Badge tone="success">Em uso</Badge> : <Badge tone="warning">Sem chaves</Badge>} />
          <CardBody className="space-y-4 text-sm">
            <p>Permite que outros sistemas (planilhas, automações, o site do escritório) leiam processos, clientes e prazos. A chave age com as mesmas permissões e regras de sigilo de quem a criou, limitada aos acessos marcados, e para de funcionar se essa pessoa sair do escritório. Guarde a chave como uma senha. Para a documentação técnica, peça ao suporte.</p>
            <ApiKeyList items={apiKeys.map((k) => ({ ...k, expiresAt: k.expiresAt ? k.expiresAt.toISOString() : null, lastUsedAt: k.lastUsedAt ? k.lastUsedAt.toISOString() : null, createdAt: k.createdAt.toISOString() }))} scopeLabels={scopeLabels} />
            <ApiKeyForm scopes={scopeOptions} />
          </CardBody>
        </Card>
        <Card>
          <CardHeader title="Webhooks — avisos para outros sistemas" action={hooks.some((h) => h.enabled) ? <Badge tone="success">Em uso</Badge> : <Badge tone="warning">Nenhum ativo</Badge>} />
          <CardBody className="space-y-4 text-sm">
            <p>O LegalOS envia um aviso (POST em JSON, assinado) ao endereço que você cadastrar sempre que algo acontece: processo ou prazo cadastrado. O aviso traz só identificadores; o sistema receptor busca os detalhes pela API usando uma chave. Entregas que falham são repetidas (1 min, 5 min, 30 min, 2 h e 6 h) e dá para reenviar manualmente. Para os detalhes técnicos (assinatura, formato e verificação), peça ao suporte.</p>
            {!webhooksAvailable() ? <Alert tone="warning">Os webhooks ainda não estão disponíveis. Fale com o suporte.</Alert> : null}
            <WebhookList items={hooks.map((h) => ({ id: h.id, name: h.name, url: h.url, events: h.events, enabled: h.enabled, disabledReason: h.disabledReason, lastSuccessAt: h.lastSuccessAt ? h.lastSuccessAt.toISOString() : null }))} deliveries={deliveries.map((d) => ({ id: d.id, endpoint: d.endpoint.name, eventType: d.eventType, status: d.status as "PENDING" | "SUCCEEDED" | "FAILED", attempts: d.attempts, lastStatusCode: d.lastStatusCode, lastError: d.lastError, createdAt: d.createdAt.toISOString() }))} eventLabels={eventLabels} />
            {webhooksAvailable() ? <WebhookForm groups={eventGroups} /> : null}
          </CardBody>
        </Card>
      </div>
    </div>
  );
}
