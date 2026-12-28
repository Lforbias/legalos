import * as React from "react";
import Link from "next/link";
import { notFound } from "next/navigation";
import { ArrowLeft, CalendarClock, ClipboardList, FileText, History, Scale, ShieldCheck } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Card, CardBody, CardHeader } from "@/components/ui/card";
import { formatDateTime } from "@/lib/dates/format";
import { NotFoundError } from "@/lib/permissions/check";
import { NOTICE_KIND_LABEL } from "@/modules/inbox/schemas";
import { NoticeStatusActions, TreatmentPanel } from "@/modules/judicial/central-notice-view";
import { noticeParagraphs } from "@/lib/notices/format-text";
import { deadlineSuggestion } from "@/lib/notices/triage-rules";
import { NoticeDraftPanel } from "@/modules/judicial/notice-draft-panel";
import { suggestAvailability } from "@/server/services/notice-desk.service";
import { savedNoticeDraft } from "@/server/services/notice-draft.service";
import { noticeClock } from "@/server/services/notice-clock.service";
import { NoticeClockCard } from "@/modules/judicial/notice-clock-ui";
import { PublicNoticeLink } from "@/modules/judicial/public-notice-link";
import { can } from "@/server/context";
import { listCases } from "@/server/services/case.service";
import { centralCaseCard, getCentralNotice } from "@/server/services/central-judicial.service";
import { listActiveMembers } from "@/server/services/members";
import { requireTenant } from "@/server/session";
import { plural } from "@/lib/format/plural";
import type { Metadata } from "next";

const br = (ymd: string | null) => (ymd ? `${ymd.slice(8, 10)}/${ymd.slice(5, 7)}/${ymd.slice(0, 4)}` : "—");
const STATUS: Record<string, { label: string; tone: "warning" | "success" | "neutral" }> = { NEW: { label: "Não tratada", tone: "warning" }, DISTRIBUTED: { label: "Não tratada", tone: "warning" }, PROCESSED: { label: "Tratada", tone: "success" }, DISCARDED: { label: "Descartada", tone: "neutral" } };
const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** Divide o texto em trechos, marcando o nome pesquisado e a OAB (sem HTML vindo do diário). */
function highlight(text: string, terms: string[]) {
  const clean = terms.map((t) => t.trim()).filter((t) => t.length >= 3);
  if (!clean.length) return [{ text, mark: false }];
  const re = new RegExp(`(${clean.map(escapeRe).join("|")})`, "gi");
  return text.split(re).filter(Boolean).map((part) => ({ text: part, mark: clean.some((t) => t.toLowerCase() === part.toLowerCase()) }));
}

export const metadata: Metadata = { title: "Publicação" };

export default async function PublicacaoPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const { ctx } = await requireTenant();
  if (!can(ctx, "cases:read") || !/^[0-9a-f-]{36}$/i.test(id)) notFound();
  const n = await getCentralNotice(ctx, id).catch((e) => { if (e instanceof NotFoundError) notFound(); throw e; });
  const canWrite = can(ctx, "cases:write");
  const open = n.status !== "PROCESSED" && n.status !== "DISCARDED";
  const [card, members, cases] = await Promise.all([
    n.caseId ? centralCaseCard(ctx, n.caseId) : Promise.resolve(null),
    canWrite ? listActiveMembers(ctx) : Promise.resolve([]),
    canWrite && !n.caseId ? listCases(ctx, { board: true, acervo: "all" }).then((r) => r.items.map((i) => ({ id: i.id, title: i.title, number: i.number }))) : Promise.resolve([]),
  ]);
  const st = STATUS[n.status] ?? { label: n.status, tone: "neutral" as const };
  const terms = n.pesquisado ? [n.pesquisado.name, ...(n.pesquisado.oabNumber ? [n.pesquisado.oabNumber, `${n.pesquisado.oabNumber}/${n.pesquisado.oabUf}`] : [])] : [];
  const paragraphs = noticeParagraphs(n.content).map((p) => highlight(p, terms));
  const origem = n.sourceSystem === "pje" ? "Painel do PJe" : n.sourceSystem === "eproc" ? "Painel do eproc" : n.sourceSystem === "djen" ? "DJEN" : n.sourceSystem === "astrea" ? "Importada do Astrea" : "—";
  const [ai, aiDraft] = canWrite && open ? await Promise.all([suggestAvailability(ctx), savedNoticeDraft(ctx, n.id)]) : [{ available: false, reason: null }, null];
  const clock = await noticeClock(ctx, n.id);
  const t = n.treatments;
  const suggestion = open ? deadlineSuggestion(`${n.title}\n${n.content}`, { court: [n.courtCode, n.court].filter(Boolean).join(" ") }) : null;
  const treatmentCount = t.deadlines.length + t.tasks.length + t.events.length + t.notes.length;

  return (
    <div className="space-y-4">
      <Link href="/escritorio/juridico/publicacoes" className="inline-flex items-center gap-1 text-sm text-muted hover:text-fg"><ArrowLeft className="h-4 w-4" aria-hidden />Voltar para Publicações</Link>

      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2"><Badge tone={st.tone}>{st.label}</Badge><Badge tone="neutral">{NOTICE_KIND_LABEL[n.kind]}</Badge><Badge tone="info">{n.tipo === "intimacao" ? "Intimação eletrônica" : "Diário oficial"}</Badge></div>
          <h1 className="mt-2 text-xl font-semibold">{n.title}</h1>
          <p className="mt-1 text-sm text-muted">{[n.courtCode, n.court && n.court !== n.courtCode ? n.court : null, n.caseNumber ? `Processo ${n.caseNumber}` : null].filter(Boolean).join(" · ")}</p>
          {!open ? <p className="mt-1 text-xs text-muted">{n.status === "DISCARDED" ? "Descartada" : "Concluída"}{n.encerradaPor ? ` por ${n.encerradaPor}` : ""}{n.encerradaEm ? ` em ${formatDateTime(n.encerradaEm, ctx.timezone)}` : ""}{n.discardReason ? ` — ${n.discardReason}` : ""}</p> : null}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Link href={`/escritorio/juridico/publicacoes/${n.id}/dossie`} className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-border px-3 text-sm hover:bg-surface-2"><ShieldCheck className="h-4 w-4" aria-hidden />Dossiê de diligência</Link>
          {canWrite ? <NoticeStatusActions noticeId={n.id} open={open} /> : null}
        </div>
      </div>

      <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_340px]">
        <div className="space-y-4">
          <Card>
            <CardBody>
              <dl className="grid gap-3 text-sm sm:grid-cols-4">
                <div><dt className="text-xs text-muted">Divulgado em</dt><dd>{br(n.divulgadoEm)}</dd></div>
                <div><dt className="text-xs text-muted">Publicado em</dt><dd>{br(n.publicadoEm)}</dd></div>
                <div><dt className="text-xs text-muted">Capturado em</dt><dd>{formatDateTime(n.capturadoEm, ctx.timezone)}</dd></div>
                <div><dt className="text-xs text-muted">Origem</dt><dd>{origem}</dd></div>
                {n.pesquisado ? <div className="sm:col-span-4"><dt className="text-xs text-muted">Nome pesquisado</dt><dd>{n.pesquisado.name}{n.pesquisado.oabNumber ? ` · OAB ${n.pesquisado.oabUf} ${n.pesquisado.oabNumber}` : ""}</dd></div> : null}
              </dl>
            </CardBody>
          </Card>

          <Card>
            <CardHeader title="Texto da publicação" description={n.pesquisado ? "O que foi pesquisado aparece destacado." : undefined} />
            <CardBody>
              <div className="max-w-[72ch] space-y-3 text-[15px] leading-7">{paragraphs.map((parts, k) => <p key={k} className="break-words">{parts.map((p, i) => (p.mark ? <mark key={i} className="rounded bg-warning-bg px-0.5 text-fg">{p.text}</mark> : <React.Fragment key={i}>{p.text}</React.Fragment>))}</p>)}</div>
              {n.tipo === "intimacao" ? <p className="mt-3 text-xs text-muted">O LegalOS não abre o expediente no tribunal: a ciência oficial continua com você.</p> : null}
            </CardBody>
          </Card>

          {clock ? <NoticeClockCard data={clock} /> : null}

          {canWrite && open ? (
            <Card>
              <CardHeader title="Minuta com IA" description="A IA lê a publicação, a decisão inteira nos autos, o histórico do processo e o modelo do escritório para a peça; devolve o que foi decidido, o que fazer e a minuta. Rascunho: revise antes de usar." />
              <CardBody><NoticeDraftPanel noticeId={n.id} caseId={n.caseId} initial={aiDraft} available={ai.available} reason={ai.reason} /></CardBody>
            </Card>
          ) : null}

          <Card>
            <CardHeader title="Tratamentos" description={treatmentCount ? `${treatmentCount} ${plural(treatmentCount, "registrado", "registrados")} a partir desta publicação` : "Crie a partir daqui o prazo, a audiência, a tarefa ou o registro no histórico do processo."} />
            <CardBody className="space-y-4">
              {treatmentCount ? (
                <ul className="divide-y divide-border rounded-lg border border-border text-sm">
                  {t.deadlines.map((d) => <li key={d.id} className="flex items-center gap-2 px-3 py-2"><Scale className="h-4 w-4 text-muted" aria-hidden /><Link href={`/prazos/${d.id}`} className="flex-1 hover:underline">Prazo: {d.title}</Link><span className="text-xs text-muted">vence {br(d.dueDate)}</span><Badge tone={d.status === "DRAFT" ? "warning" : "neutral"}>{d.status === "DRAFT" ? "A validar" : d.status === "VALIDATED" ? "Validado" : d.status === "FULFILLED" ? "Cumprido" : "Cancelado"}</Badge></li>)}
                  {t.events.map((e) => <li key={e.id} className="flex items-center gap-2 px-3 py-2"><CalendarClock className="h-4 w-4 text-muted" aria-hidden /><Link href="/agenda" className="flex-1 hover:underline">{e.kind === "HEARING" ? "Audiência" : "Evento"}: {e.title}</Link><span className="text-xs text-muted">{formatDateTime(new Date(e.startsAt), ctx.timezone)}</span></li>)}
                  {t.tasks.map((k) => <li key={k.id} className="flex items-center gap-2 px-3 py-2"><ClipboardList className="h-4 w-4 text-muted" aria-hidden /><Link href="/tarefas" className="flex-1 hover:underline">Tarefa: {k.title}</Link>{k.dueDate ? <span className="text-xs text-muted">{br(k.dueDate)}</span> : null}</li>)}
                  {t.notes.map((c) => <li key={c.id} className="px-3 py-2"><p className="text-xs text-muted">{c.author} · {formatDateTime(new Date(c.createdAt), ctx.timezone)}</p><p className="whitespace-pre-wrap">{c.body}</p></li>)}
                </ul>
              ) : null}
              {canWrite ? <TreatmentPanel open={open} canValidate={can(ctx, "deadlines:validate")} noticeId={n.id} hasCase={Boolean(n.caseId)} startDate={clock?.safeIntimation ?? n.publicadoEm ?? n.divulgadoEm} members={members} defaultTitle={card?.client ?? card?.title ?? n.caseNumber ?? n.title} suggestion={suggestion} court={n.courtCode} responsibleId={card?.responsibleId ?? null} /> : null}
            </CardBody>
          </Card>
        </div>

        <aside className="space-y-4">
          <Card>
            <CardHeader title="Processo" />
            <CardBody className="space-y-3 text-sm">
              {card ? (
                <>
                  <div>
                    <Link href={`/processos/${card.id}`} className="font-medium text-primary-text hover:underline">{card.number ?? "Sem número"}</Link>
                    <p>{card.client ?? card.title}</p>
                    {card.court ? <p className="text-xs text-muted">{card.court}</p> : null}
                    {card.responsible ? <p className="text-xs text-muted">Responsável: {card.responsible}</p> : null}
                  </div>
                  {card.parties.length ? <div><p className="text-xs font-medium text-muted">Partes</p><ul className="mt-1 space-y-0.5">{card.parties.map((p, i) => <li key={i}>{p.name}</li>)}</ul></div> : null}
                  <div>
                    <p className="text-xs font-medium text-muted">Atividades pendentes</p>
                    {card.deadlines.length + card.tasks.length + card.events.length === 0 ? <p className="mt-1 text-muted">Nada pendente.</p> : (
                      <ul className="mt-1 space-y-1">
                        {card.deadlines.map((d) => <li key={d.id} className="flex gap-2"><Scale className="mt-0.5 h-3.5 w-3.5 shrink-0 text-muted" aria-hidden /><span className="flex-1">{d.title}</span><span className="text-xs text-muted">{br(d.dueDate)}</span></li>)}
                        {card.events.map((e) => <li key={e.id} className="flex gap-2"><CalendarClock className="mt-0.5 h-3.5 w-3.5 shrink-0 text-muted" aria-hidden /><span className="flex-1">{e.title}</span><span className="text-xs text-muted">{formatDateTime(new Date(e.startsAt), ctx.timezone)}</span></li>)}
                        {card.tasks.map((k) => <li key={k.id} className="flex gap-2"><ClipboardList className="mt-0.5 h-3.5 w-3.5 shrink-0 text-muted" aria-hidden /><span className="flex-1">{k.title}</span>{k.dueDate ? <span className="text-xs text-muted">{br(k.dueDate)}</span> : null}</li>)}
                      </ul>
                    )}
                  </div>
                  <div>
                    <p className="text-xs font-medium text-muted">Histórico recente</p>
                    <ul className="mt-1 space-y-1">
                      {card.history.map((h) => <li key={h.id} className="flex gap-2"><History className="mt-0.5 h-3.5 w-3.5 shrink-0 text-muted" aria-hidden /><span className="flex-1">{h.title}</span><span className="whitespace-nowrap text-xs text-muted">{formatDateTime(new Date(h.occurredAt), ctx.timezone).slice(0, 10)}</span></li>)}
                    </ul>
                    <Link href={`/processos/${card.id}?aba=andamentos`} className="mt-2 inline-block text-xs font-medium text-primary-text hover:underline">Ver histórico completo</Link>
                  </div>
                </>
              ) : (
                <>
                  <p className="flex items-center gap-2 text-warning"><FileText className="h-4 w-4" aria-hidden />Sem processo vinculado.</p>
                  <p className="text-xs text-muted">Vincule para criar prazo e histórico e ver as atividades do processo aqui.</p>
                  {canWrite ? <PublicNoticeLink noticeId={n.id} cases={cases} /> : null}
                </>
              )}
            </CardBody>
          </Card>
        </aside>
      </div>
    </div>
  );
}
