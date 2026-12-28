import Link from "next/link";
import { notFound } from "next/navigation";
import { AccessDenied } from "@/components/layout/access-denied";
import { PageHeader } from "@/components/layout/page-header";
import { RecordBackLink } from "@/components/layout/record-back-link";
import { Badge } from "@/components/ui/badge";
import { buttonVariants } from "@/components/ui/button";
import { Card, CardBody, CardHeader } from "@/components/ui/card";
import { TabsNav } from "@/components/ui/tabs-nav";
import { formatDate } from "@/lib/dates/format";
import { formatPhone } from "@/lib/format/phone";
import { NotFoundError } from "@/lib/permissions/check";
import { formatDocument } from "@/lib/validation/br-documents";
import { uuidSchema } from "@/lib/validation/common";
import { CASE_STATUS_LABEL } from "@/modules/cases/schemas";
import { ClientActionsMenu } from "@/modules/clients/client-actions-menu";
import { ContactsManager } from "@/modules/clients/contacts-manager";
import { CLIENT_STATUS_LABEL, CLIENT_TYPE_LABEL } from "@/modules/clients/schemas";
import { MemoForm } from "@/modules/clients/memo-form";
import { canWriteMemo, listClientMemos, memoRecipients } from "@/server/services/client-memo.service";
import { ClientDocuments } from "@/modules/documents/client-documents";
import { DocumentRequestsSection } from "@/modules/documents/request-section";
import { can } from "@/server/context";
import { listCasesForClient } from "@/server/services/case.service";
import { getClient } from "@/server/services/client.service";
import { PortalPanel } from "@/modules/portal/portal-panel";
import { listClientDocumentsToSend } from "@/server/services/client-documents-send.service";
import { canPreviewPortal } from "@/server/services/portal-preview.service";
import { listPortalAccess } from "@/server/services/portal.service";
import { ClientWhatsappCard } from "@/modules/whatsapp/client-whatsapp-card";
import { VaultPanel } from "@/modules/vault/vault-panel";
import { listClientCredentials, VAULT_SYSTEMS } from "@/server/services/client-vault.service";
import { ClientPendingsPanel } from "@/modules/portal/plus-ui";
import { pendingCharges } from "@/server/services/pending-charge.service";
import { listPendingsForClient } from "@/server/services/portal-plus.service";
import { requireTenant } from "@/server/session";
import { formatYmd, todayYmd } from "@/lib/dates/ymd";
import { formatMoneyBR } from "@/lib/validation/money";
import { listActivities } from "@/server/services/activity.service";
import { conversationsOfClient } from "@/server/services/chat-links.service";
import { entryTotalsFor } from "@/server/services/finance.service";
import { recordMetadata } from "@/server/record-metadata";

const TONE = { ACTIVE: "success", PROSPECT: "info", INACTIVE: "neutral" } as const;

export function generateMetadata({ params }: { params: Promise<{ id: string }> }) {
  return recordMetadata("Cliente", params, async (ctx, id) => (await getClient(ctx, id)).name);
}


function Item({ label, children }: { label: string; children: React.ReactNode }) {
  // campo vazio não ocupa a ficha: o convite para completar fica no fim do quadro
  if (!children) return null;
  return (
    <div>
      <dt className="text-xs text-muted">{label}</dt>
      <dd className="mt-0.5 text-sm">{children}</dd>
    </div>
  );
}

export default async function ClientDetailPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ aba?: string; documento?: string }> }) {
  const { ctx, organization } = await requireTenant();
  if (!can(ctx, "clients:read")) return <AccessDenied />;
  const parsed = uuidSchema.safeParse((await params).id);
  if (!parsed.success) notFound();
  const client = await getClient(ctx, parsed.data).catch((e) => (e instanceof NotFoundError ? null : Promise.reject(e)));
  if (!client) notFound();

  const canCases = can(ctx, "cases:read");
  const canDocs = can(ctx, "documents:read");
  const tabs = [
    { key: "resumo", label: "Resumo" },
    { key: "contatos", label: "Contatos", count: client.contacts.length },
    ...(canCases ? [{ key: "processos", label: "Processos" }] : []),
    ...(canDocs ? [{ key: "documentos", label: "Documentos" }] : []),
    ...(can(ctx, "clients:write") && can(ctx, "members:invite") ? [{ key: "portal", label: "Portal" }] : []),
    ...(can(ctx, "vault:read") || can(ctx, "vault:manage") ? [{ key: "cofre", label: "Cofre" }] : []),
  ];
  const sp = await searchParams;
  const requested = sp.aba ?? "resumo";
  // "Enviar ao cliente" no documento: só vale se o documento for deste cliente e visível para quem abriu
  const offerDocument = sp.documento && canDocs && can(ctx, "documents:write") ? (await listClientDocumentsToSend(ctx, client.id)).find((d) => d.id === sp.documento) : undefined;
  const tab = tabs.some((t) => t.key === requested) ? requested : "resumo";
  const tz = organization.timezone;

  const address = [client.addressStreet, client.addressNumber, client.addressComplement, client.addressDistrict, [client.addressCity, client.addressState].filter(Boolean).join("/"), client.addressZip]
    .filter(Boolean)
    .join(", ");

  const missingData = [client.tradeName, client.document, client.email, client.phone, address, ...(client.type === "PERSON" ? [client.birthDate, client.rg, client.maritalStatus, client.nationality, client.profession] : [])].filter((v) => !v).length;

  return (
    <div className="mx-auto max-w-7xl">
      <RecordBackLink href="/clientes">Clientes</RecordBackLink>
      <PageHeader
        title={client.name}
        description={`${CLIENT_TYPE_LABEL[client.type]}${client.document ? ` · ${formatDocument(client.type, client.document)}` : ""}`}
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <Badge tone={TONE[client.status]}>{CLIENT_STATUS_LABEL[client.status]}</Badge>
            {client.phone ? <a href={`tel:${client.phone}`} className={buttonVariants({ variant: "secondary", className: "md:hidden" })}>Ligar</a> : null}
            {client.phone && can(ctx, "whatsapp:read") ? <Link href={`/clientes/${client.id}#conversar`} className={buttonVariants({ variant: "secondary", className: "md:hidden" })}>WhatsApp</Link> : null}
            {can(ctx, "cases:write") ? <Link href={`/processos/novo?cliente=${client.id}`} className={buttonVariants({})}>Novo processo</Link> : null}
            <Link href={`/area-de-trabalho/${client.id}`} className={buttonVariants({ variant: "secondary" })}>Abrir pasta</Link>
            <ClientActionsMenu
              clientId={client.id}
              clientName={client.name}
              dossier={ctx.isOwner}
              canDelete={can(ctx, "clients:delete")}
              links={[
                ...(can(ctx, "tasks:write") || can(ctx, "deadlines:write") ? [{ href: `/agenda/novo?tipo=evento&cliente=${client.id}`, label: "Marcar reunião" }] : []),
                ...(canPreviewPortal(ctx) ? [{ href: `/clientes/${client.id}/previa`, label: "Ver como o cliente vê", prefetch: false }] : []),
                ...(can(ctx, "clients:write") ? [{ href: `/clientes/${client.id}/editar`, label: "Editar" }] : []),
              ]}
            />
          </div>
        }
      />
      <TabsNav base={`/clientes/${client.id}`} current={tab} tabs={tabs} compactOnMobile />

      {tab === "resumo" ? <ClientSituation clientId={client.id} ctx={ctx} tz={tz} /> : null}

      {tab === "resumo" && can(ctx, "documents:write") ? (
        <section aria-label="Próximos passos" className="mb-4 flex flex-wrap items-center gap-2 rounded-xl border border-border bg-surface p-3" data-testid="client-next-steps">
          <h2 className="mr-1 text-sm font-semibold">Próximos passos</h2>
          <Link href={`/documentos/gerar?cliente=${client.id}`} className={buttonVariants({ size: "sm" })}>Gerar contrato e procuração</Link>
          <Link href={`/assinaturas?cliente=${client.id}`} className={buttonVariants({ variant: "secondary", size: "sm" })}>Pedir assinatura</Link>
        </section>
      ) : null}

      {tab === "resumo" ? (
        <div className={`grid items-start gap-4 ${can(ctx, "whatsapp:read") ? "lg:grid-cols-2" : "lg:grid-cols-[2fr_1fr]"}`}>
          <Card className="min-w-0">
            <CardHeader title="Dados cadastrais" />
            <CardBody>
              <dl className="grid gap-4 sm:grid-cols-2">
                <Item label={client.type === "PERSON" ? "Nome completo" : "Razão social"}>{client.name}</Item>
                <Item label={client.type === "PERSON" ? "Nome social" : "Nome fantasia"}>{client.tradeName}</Item>
                <Item label={client.type === "PERSON" ? "CPF" : "CNPJ"}>{client.document ? formatDocument(client.type, client.document) : null}</Item>
                {client.type === "PERSON" ? <Item label="Data de nascimento">{client.birthDate ? formatDate(client.birthDate, "UTC") : null}</Item> : null}
                {client.type === "PERSON" ? <Item label="RG">{client.rg}</Item> : null}
                {client.type === "PERSON" ? <Item label="Estado civil">{client.maritalStatus}</Item> : null}
                {client.type === "PERSON" ? <Item label="Nacionalidade">{client.nationality}</Item> : null}
                {client.type === "PERSON" ? <Item label="Profissão">{client.profession}</Item> : null}
                <Item label="E-mail">{client.email ? <a href={`mailto:${client.email}`} className="break-all hover:underline">{client.email}</a> : null}</Item>
                <Item label="Telefone">{client.phone ? <a href={`tel:${client.phone}`} className="hover:underline">{formatPhone(client.phone)}</a> : null}</Item>
                {address ? <div className="sm:col-span-2">
                  <Item label="Endereço">{address}</Item>
                </div> : null}
                {client.notes ? <div className="sm:col-span-2">
                  <Item label="Observações internas"><span className="whitespace-pre-wrap">{client.notes}</span></Item>
                </div> : null}
              </dl>
              {missingData > 0 && can(ctx, "clients:write") ? (
                <Link href={`/clientes/${client.id}/editar`} className="mt-4 inline-block text-sm text-primary-text underline">Completar cadastro (faltam {missingData} {missingData === 1 ? "dado" : "dados"})</Link>
              ) : null}
            </CardBody>
          </Card>
          <div className="min-w-0 space-y-4">
            <ClientMemos clientId={client.id} ctx={ctx} tz={tz} />
            <div id="conversar" className="scroll-mt-20 space-y-4">
              <ClientWhatsappCard ctx={ctx} client={client} offerDocument={offerDocument ? { id: offerDocument.id, name: offerDocument.name } : undefined} />
            </div>
            <Card>
              <CardHeader title="Etiquetas" />
              <CardBody>
                {client.tags.length ? (
                  <div className="flex flex-wrap gap-1.5">
                    {client.tags.map((t) => (
                      <Badge key={t} tone="accent">
                        {t}
                      </Badge>
                    ))}
                  </div>
                ) : (
                  <p className="text-sm text-muted">Sem etiquetas.</p>
                )}
              </CardBody>
            </Card>
            <Card>
              <CardHeader title="Registro" />
              <CardBody className="space-y-1 text-xs text-muted">
                <p>Cadastrado em {formatDate(client.createdAt, tz)}</p>
                <p>Atualizado em {formatDate(client.updatedAt, tz)}</p>
              </CardBody>
            </Card>
          </div>
        </div>
      ) : null}

      {tab === "contatos" ? (
        <ContactsManager
          clientId={client.id}
          canWrite={can(ctx, "clients:write")}
          contacts={client.contacts.map((c) => ({ id: c.id, name: c.name, role: c.role, email: c.email, phone: c.phone, isPrimary: c.isPrimary, notes: c.notes }))}
        />
      ) : null}

      {tab === "processos" ? <ClientCases clientId={client.id} ctx={ctx} /> : null}

      {tab === "portal" ? await (async () => {
        const access = await listPortalAccess(ctx, client.id);
        const pend = await listPendingsForClient(ctx, client.id);
        const charges = await pendingCharges(ctx, client.id, organization.name);
        const when = new Intl.DateTimeFormat("pt-BR", { timeZone: tz, dateStyle: "short", timeStyle: "short" });
        return (
          <div className="space-y-6">
            <PortalPanel clientId={client.id} canManage accounts={access.accounts.map((a) => ({ id: a.id, name: a.name, email: a.email }))} invitations={access.invitations.map((i) => ({ id: i.id, email: i.email, hasLink: i.hasLink }))} />
            <div>
              <h2 className="mb-2 text-sm font-semibold">Pendências do cliente</h2>
              <ClientPendingsPanel clientId={client.id} canWrite={can(ctx, "clients:write")} rows={pend.map((x) => ({ id: x.id, title: x.title, description: x.description, status: x.status, dueDate: x.dueDate ? x.dueDate.toISOString().slice(0, 10) : null, clientNote: x.clientNote, chargeTarget: charges.get(x.id)?.target ?? null, lastCharge: charges.get(x.id)?.lastAt ? `${when.format(charges.get(x.id)!.lastAt!)}${charges.get(x.id)!.lastBy ? `, por ${charges.get(x.id)!.lastBy}` : ""}` : null }))} />
              <p className="mt-3 text-sm"><Link className="underline" href={`/portal-equipe/${client.id}`}>Abrir as mensagens deste cliente pelo portal</Link></p>
            </div>
          </div>
        );
      })() : null}

      {tab === "cofre" ? await (async () => {
        const items = await listClientCredentials(ctx, client.id);
        return <VaultPanel clientId={client.id} systems={VAULT_SYSTEMS} canRead={can(ctx, "vault:read")} canManage={can(ctx, "vault:manage")} items={items.map((c) => ({ id: c.id, system: c.system, label: c.label, updatedAt: c.updatedAt.toISOString(), lastRevealedAt: c.lastRevealedAt?.toISOString() ?? null, lastRevealedBy: c.lastRevealedBy }))} />;
      })() : null}

      {tab === "documentos" ? <DocumentRequestsSection ctx={ctx} clientId={client.id} orgName={organization.name} /> : null}

      {tab === "documentos" ? (
        <>
          <p className="mb-3 text-sm"><Link href={`/clientes/${client.id}/conversas`} className="underline">Conversas exportadas do celular do cliente</Link></p>
          <ClientDocuments ctx={ctx} clientId={client.id} revalidate={`/clientes/${client.id}`} />
        </>
      ) : null}
    </div>
  );
}

/** O que se pergunta quando o cliente liga: quatro quadros, cada um só para quem pode ver aquele dado. */
async function ClientSituation({ clientId, ctx, tz }: { clientId: string; ctx: Parameters<typeof listClientMemos>[0]; tz: string }) {
  const canActivities = can(ctx, "tasks:read") || can(ctx, "deadlines:read");
  const [cases, next, money, conversations] = await Promise.all([
    can(ctx, "cases:read") ? listCasesForClient(ctx, clientId) : null,
    canActivities ? listActivities(ctx, { clientId, status: "open", from: todayYmd(tz) }, { take: 1 }).then((r) => r.items[0] ?? null) : undefined,
    can(ctx, "finance:read") ? entryTotalsFor(ctx, { clientId }) : null,
    can(ctx, "whatsapp:read") ? conversationsOfClient(ctx, clientId) : null,
  ]);
  const lastAt = conversations?.[0]?.lastMessageAt;
  const tiles = [
    ...(cases ? [{ label: "Processos ativos", value: String(cases.filter((c) => c.status === "ACTIVE").length), href: `/clientes/${clientId}?aba=processos` }] : []),
    ...(next !== undefined ? [{ label: "Próxima data", value: next?.date ? `${formatYmd(next.date)}${next.time ? ` · ${next.time}` : ""}` : "Nada marcado", hint: next?.title, href: next?.href ?? "/agenda" }] : []),
    ...(money ? [{ label: "A receber", value: formatMoneyBR(money.receivable.remaining), href: `/financeiro/lancamentos?tipo=receber&cliente=${clientId}` }] : []),
    ...(conversations ? [{ label: "Última conversa", value: lastAt ? formatDate(lastAt, tz) : "Sem conversa", href: `/clientes/${clientId}#conversar` }] : []),
  ];
  if (!tiles.length) return null;
  return (
    <section aria-label="Situação do cliente" className="mb-4 grid grid-cols-2 gap-3 lg:grid-cols-4" data-testid="client-situation">
      {tiles.map((t) => (
        <Link key={t.label} href={t.href} className="min-w-0 rounded-xl border border-border bg-surface p-3 hover:bg-surface-2">
          <span className="block text-xs text-muted">{t.label}</span>
          <span className="mt-0.5 block text-lg font-semibold tabular-nums">{t.value}</span>
          {"hint" in t && t.hint ? <span className="block truncate text-xs text-muted">{t.hint}</span> : null}
        </Link>
      ))}
    </section>
  );
}

async function ClientMemos({ clientId, ctx, tz }: { clientId: string; ctx: Parameters<typeof listClientMemos>[0]; tz: string }) {
  const [memos, to] = await Promise.all([listClientMemos(ctx, clientId), canWriteMemo(ctx) ? memoRecipients(ctx, clientId) : null]);
  const when = new Intl.DateTimeFormat("pt-BR", { timeZone: tz, dateStyle: "short", timeStyle: "short" });
  return (
    <Card data-testid="client-memos">
      <CardHeader title="Recados" />
      <CardBody className="space-y-3">
        {to ? <MemoForm clientId={clientId} members={to.members} suggested={to.suggested} /> : null}
        {memos.length ? (
          <ul className="divide-y divide-border">
            {memos.map((m) => (
              <li key={m.id} className="py-2">
                <p className="whitespace-pre-wrap break-words text-sm">{m.body}</p>
                <p className="mt-0.5 text-xs text-muted">{when.format(m.createdAt)} · {m.author ?? "Autor removido"}{m.recipient ? ` → ${m.recipient}` : ""}</p>
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-sm text-muted">Nenhum recado anotado.</p>
        )}
      </CardBody>
    </Card>
  );
}

async function ClientCases({ clientId, ctx }: { clientId: string; ctx: Parameters<typeof listCasesForClient>[0] }) {
  const cases = await listCasesForClient(ctx, clientId);
  return (
    <Card>
      <CardHeader title="Processos do cliente" description="Processos sigilosos só aparecem para quem tem acesso a eles." action={can(ctx, "cases:write") ? <Link href={`/processos/novo?cliente=${clientId}`} className={buttonVariants({ size: "sm" })}>Novo processo para este cliente</Link> : undefined} />
      <CardBody>
        {cases.length === 0 ? (
          <div className="space-y-3">
            <p className="text-sm text-muted">Nenhum processo vinculado.</p>
            {can(ctx, "cases:write") ? <Link href={`/processos/novo?cliente=${clientId}`} className={buttonVariants({ variant: "secondary", size: "sm" })}>Novo processo para este cliente</Link> : null}
          </div>
        ) : (
          <ul className="divide-y divide-border">
            {cases.map((c) => (
              <li key={c.id} className="flex flex-wrap items-center justify-between gap-2 py-2">
                <div className="min-w-0">
                  <Link href={`/processos/${c.id}`} className="text-sm font-medium hover:underline">
                    {c.title}
                  </Link>
                  <p className="text-xs text-muted">
                    {c.number ?? "Sem número"}
                    {c.area ? ` · ${c.area}` : ""}
                  </p>
                </div>
                <Badge tone={c.status === "ACTIVE" ? "success" : "neutral"}>{CASE_STATUS_LABEL[c.status]}</Badge>
              </li>
            ))}
          </ul>
        )}
      </CardBody>
    </Card>
  );
}
