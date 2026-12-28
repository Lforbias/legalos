/**
 * Dossiê do cliente: tudo o que o LegalOS sabe dele, em arquivos de texto, para gravar no Google Drive.
 * Nunca entram senhas do cofre, processos sigilosos nem conversas ligadas a eles. Quem lê no Drive não passa pelas
 * permissões daqui, por isso só o dono do escritório monta e grava.
 */
import { db } from "@/lib/db/client";
import { formatDate, formatDateTime } from "@/lib/dates/format";
import { ForbiddenError, NotFoundError } from "@/lib/permissions/check";
import { currentText } from "@/lib/whatsapp/message-text";
import type { TenantContext } from "@/server/context";
import { consolidatedHistory } from "./case-extras.service";

export type DossierFileContent = { path: string; content: string };

const MAX_MESSAGES = 20_000;
const money = (v: { toString(): string } | null | undefined) => (v == null ? "" : Number(v.toString()).toLocaleString("pt-BR", { style: "currency", currency: "BRL" }));
const day = (d: Date | null | undefined) => (d ? formatDate(d, "UTC") : "");
const lines = (rows: (string | false | null | undefined)[]) => rows.filter(Boolean).join("\n");
const field = (label: string, value: unknown) => (value ? `- ${label}: ${String(value)}` : null);
const section = (title: string, rows: (string | null)[], empty = "Nada registrado.") => `## ${title}\n\n${rows.length ? rows.join("\n") : empty}\n`;
const clean = (s: string) => s.replace(/[\\/]/g, "-").replace(/\s+/g, " ").trim().slice(0, 120) || "Sem nome";

export function assertDossierAccess(ctx: TenantContext) {
  if (!ctx.isOwner) throw new ForbiddenError("dossiê (só o dono do escritório)");
}

export async function buildDossier(ctx: TenantContext, clientId: string): Promise<{ clientName: string; document: string | null; files: DossierFileContent[] }> {
  assertDossierAccess(ctx);
  const org = ctx.organizationId;
  const client = await db.client.findFirst({ where: { id: clientId, organizationId: org, deletedAt: null }, include: { contacts: { orderBy: { createdAt: "asc" } } } });
  if (!client) throw new NotFoundError("Cliente não encontrado.");

  const allCases = await db.case.findMany({ where: { organizationId: org, deletedAt: null, parties: { some: { clientId } } }, orderBy: [{ createdAt: "asc" }, { id: "asc" }] });
  const cases = allCases.filter((c) => !c.confidential);
  const caseIds = cases.map((c) => c.id);
  const secret = new Set((await db.case.findMany({ where: { organizationId: org, confidential: true }, select: { id: true } })).map((c) => c.id));
  // cliente cujos processos são todos sigilosos: conversa sem marcação é, na prática, sobre eles
  const onlySecret = allCases.length > 0 && cases.length === 0;

  const [chats, mails] = await Promise.all([
    db.whatsappConversation.findMany({ where: { organizationId: org, clientId }, select: { id: true, contactName: true, waId: true, caseId: true, caseLinks: { select: { caseId: true } }, historyMarks: { select: { caseId: true } } } }),
    db.$queryRaw<{ id: string; subject: string; contact_email: string; case_id: string | null }[]>`SELECT id, subject, contact_email, case_id FROM chat_email_conversations WHERE organization_id = ${org}::uuid AND client_id = ${clientId}::uuid`,
  ]);
  const hidden = new Set<string>();
  for (const c of chats) if (onlySecret || [c.caseId, ...c.caseLinks.map((l) => l.caseId), ...c.historyMarks.map((m) => m.caseId)].some((id) => id && secret.has(id))) hidden.add(c.id);
  for (const m of mails) if (m.case_id ? secret.has(m.case_id) : onlySecret) hidden.add(m.id);

  // ---- conversas por mês
  const months = new Map<string, { at: Date; line: string }[]>();
  const month = new Intl.DateTimeFormat("en-CA", { timeZone: ctx.timezone, year: "numeric", month: "2-digit" });
  const add = (at: Date, line: string) => { const k = month.format(at).slice(0, 7); months.set(k, [...(months.get(k) ?? []), { at, line }]); };
  const openChats = chats.filter((c) => !hidden.has(c.id));
  const names = new Map(openChats.map((c) => [c.id, c.contactName || c.waId]));
  const messages = openChats.length
    ? await db.whatsappMessage.findMany({ where: { organizationId: org, conversationId: { in: openChats.map((c) => c.id) } }, orderBy: { createdAt: "desc" }, take: MAX_MESSAGES, select: { id: true, conversationId: true, direction: true, type: true, body: true, editedBody: true, deletedAt: true, mediaName: true, createdAt: true } })
    : [];
  const audioIds = messages.filter((m) => m.type === "audio").map((m) => m.id);
  const transcripts = new Map(audioIds.length ? (await db.whatsappTranscript.findMany({ where: { organizationId: org, messageId: { in: audioIds } }, select: { messageId: true, text: true } })).map((t) => [t.messageId, t.text]) : []);
  for (const m of messages) {
    const who = m.direction === "IN" ? "Cliente" : m.direction === "OUT" ? "Escritório" : "Nota interna";
    const media = m.type === "audio" ? `[áudio]${transcripts.has(m.id) ? ` ${transcripts.get(m.id)}` : " (sem transcrição)"}` : m.type === "text" || m.type === "call" ? "" : `[${m.type}${m.mediaName ? `: ${m.mediaName}` : ""}]`;
    add(m.createdAt, `**${formatDateTime(m.createdAt, ctx.timezone)} · WhatsApp · ${who}** (${names.get(m.conversationId)})\n${lines([media, currentText(m)])}`);
  }
  const openMails = mails.filter((m) => !hidden.has(m.id));
  if (openMails.length) {
    const subjects = new Map(openMails.map((m) => [m.id, m]));
    const rows = await db.$queryRaw<{ conversation_id: string; direction: string; body: string; status: string; created_at: Date }[]>`
      SELECT conversation_id, direction, body, status, created_at FROM chat_email_messages
      WHERE organization_id = ${org}::uuid AND conversation_id = ANY(${openMails.map((m) => m.id)}::uuid[]) AND status IN ('RECEIVED', 'SENT', 'NOTE')
      ORDER BY created_at DESC LIMIT ${MAX_MESSAGES}`;
    for (const r of rows) {
      const t = subjects.get(r.conversation_id)!;
      add(r.created_at, `**${formatDateTime(r.created_at, ctx.timezone)} · E-mail ${r.direction === "IN" ? "recebido de" : r.direction === "OUT" ? "enviado para" : "(nota) sobre"} ${t.contact_email}**\nAssunto: ${t.subject}\n\n${r.body}`);
    }
  }

  // ---- o que está em aberto
  const mine = { organizationId: org, deletedAt: null, OR: [{ caseId: { in: caseIds } }, { clientId, caseId: null }] };
  const [tasks, deadlines, events, documents, money_] = await Promise.all([
    db.task.findMany({ where: { AND: [mine, { status: { notIn: ["DONE", "CANCELED"] } }] }, orderBy: { dueDate: "asc" }, take: 100 }),
    db.deadline.findMany({ where: { organizationId: org, caseId: { in: caseIds }, status: { notIn: ["FULFILLED", "CANCELED"] } }, orderBy: { dueDate: "asc" }, take: 100 }),
    db.agendaEvent.findMany({ where: { AND: [mine, { startsAt: { gte: new Date() }, status: { notIn: ["DONE", "CANCELED"] } }] }, orderBy: { startsAt: "asc" }, take: 50 }),
    db.document.findMany({ where: mine, orderBy: { createdAt: "asc" }, select: { name: true, caseId: true, createdAt: true, driveLink: { select: { webViewLink: true } } } }),
    db.financeEntry.findMany({ where: { organizationId: org, canceledAt: null, OR: [{ caseId: { in: caseIds } }, { clientId, caseId: null }] }, orderBy: { dueDate: "asc" } }),
  ]);
  const titleOf = new Map(cases.map((c) => [c.id, c.title]));
  const at = (caseId: string | null) => (caseId ? ` (${titleOf.get(caseId)})` : "");
  const doc = (d: (typeof documents)[number]) => `- ${day(d.createdAt)} ${d.name}${d.driveLink ? ` — ${d.driveLink.webViewLink}` : " — só no LegalOS"}`;
  const finance = (e: (typeof money_)[number]) => `- ${day(e.dueDate)} · ${e.kind === "RECEIVABLE" ? "A receber" : "A pagar"} · ${money(e.amount)} (pago ${money(e.paidAmount)}) · ${e.status} · ${e.description}`;

  const files: DossierFileContent[] = [];
  files.push({
    path: "00 Situação atual.md",
    content: lines([
      `# ${client.name}`, "",
      section("Processos", cases.map((c) => `- ${c.title}${c.number ? ` (${c.number})` : ""}: ${c.archivedAt ? "arquivado" : c.status}${c.phase ? `, fase ${c.phase}` : ""}`)),
      section("Próximos compromissos", events.map((e) => `- ${formatDateTime(e.startsAt, ctx.timezone)} ${e.title}${at(e.caseId)}`)),
      section("Prazos em aberto", deadlines.map((d) => `- ${day(d.dueDate)} ${d.title}${at(d.caseId)}${d.status === "DRAFT" ? " — rascunho, sem validação" : ""}`)),
      section("Tarefas em aberto", tasks.map((t) => `- ${day(t.dueDate) || "sem data"} ${t.title}${at(t.caseId)}`)),
    ]),
  });
  files.push({
    path: "01 Cadastro.md",
    content: lines([
      "# Cadastro", "",
      field("Nome", client.name), field("Nome social ou fantasia", client.tradeName), field("Tipo", client.type === "PERSON" ? "Pessoa física" : "Pessoa jurídica"),
      field("CPF/CNPJ", client.document), field("RG", client.rg), field("Nascimento", day(client.birthDate)), field("Estado civil", client.maritalStatus),
      field("Nacionalidade", client.nationality), field("Profissão", client.profession), field("E-mail", client.email), field("Telefone", client.phone),
      field("Endereço", [client.addressStreet, client.addressNumber, client.addressComplement, client.addressDistrict, client.addressCity, client.addressState, client.addressZip].filter(Boolean).join(", ")),
      "", section("Contatos", client.contacts.map((k) => `- ${k.name}${k.role ? ` (${k.role})` : ""} ${[k.phone, k.email].filter(Boolean).join(" · ")}`)),
      client.notes ? section("Observações internas", [client.notes]) : null,
    ]),
  });
  files.push({ path: "02 Documentos.md", content: lines(["# Documentos do cliente", "", section("Sem processo", documents.filter((d) => !d.caseId).map(doc))]) });
  for (const [key, list] of [...months].sort()) files.push({ path: `03 Conversas/${key}.md`, content: lines([`# Conversas de ${key}`, "", list.sort((a, b) => a.at.getTime() - b.at.getTime()).map((m) => m.line).join("\n\n")]) });

  const used = new Set<string>();
  for (const c of cases) {
    let folder = clean(c.number ? `${c.number} - ${c.title}` : c.title);
    if (used.has(folder)) folder = `${folder} (${c.id.slice(0, 8)})`;
    used.add(folder);
    const history = (await consolidatedHistory(ctx, c.id, 2000, { complete: true })).filter((i) => !(i.mark && hidden.has(i.mark.conversationId)));
    files.push({
      path: `Processos/${folder}/Resumo.md`,
      content: lines([
        `# ${c.title}`, "",
        field("Número", c.number), field("Situação", c.archivedAt ? "arquivado" : c.status), field("Fase", c.phase), field("Área", c.area), field("Assunto", c.subject),
        field("Tribunal", [c.court, c.courtUnit, c.courtState].filter(Boolean).join(" · ")), field("Distribuído em", day(c.distributedAt)), field("Valor da causa", money(c.claimValue)),
        c.notes ? `\n## Observações internas\n\n${c.notes}` : null,
      ]),
    });
    files.push({ path: `Processos/${folder}/Histórico.md`, content: lines([`# Histórico — ${c.title}`, "", ...history.map((i) => `- ${formatDateTime(new Date(i.at), ctx.timezone)} · ${i.source}${i.upcoming ? " (a acontecer)" : ""} · ${i.title}${i.by ? ` · por ${i.by}` : ""}${i.detail ? `\n  ${i.detail.replace(/\s*\n\s*/g, " ")}` : ""}`)]) });
    files.push({ path: `Processos/${folder}/Documentos.md`, content: lines([`# Documentos — ${c.title}`, "", ...documents.filter((d) => d.caseId === c.id).map(doc)]) });
    files.push({ path: `Processos/${folder}/Financeiro.md`, content: lines([`# Financeiro — ${c.title}`, "", ...money_.filter((e) => e.caseId === c.id).map(finance)]) });
  }
  const loose = money_.filter((e) => !e.caseId);
  if (loose.length) files.push({ path: "Financeiro sem processo.md", content: lines(["# Financeiro sem processo", "", ...loose.map(finance)]) });

  files.push({
    path: "dados/cliente.json",
    content: JSON.stringify({
      cliente: { id: client.id, nome: client.name, documento: client.document, email: client.email, telefone: client.phone },
      processos: cases.map((c) => ({ id: c.id, numero: c.number, titulo: c.title, situacao: c.status, fase: c.phase })),
      prazos: deadlines.map((d) => ({ data: d.dueDate.toISOString().slice(0, 10), titulo: d.title, processo: d.caseId, situacao: d.status })),
      compromissos: events.map((e) => ({ inicio: e.startsAt.toISOString(), titulo: e.title, processo: e.caseId })),
    }, null, 2),
  });
  return { clientName: client.name, document: client.document, files };
}
