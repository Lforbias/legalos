import type { Metadata } from "next";
import Link from "next/link";
import { ArrowLeft, ExternalLink } from "lucide-react";
import { notFound } from "next/navigation";
import { AccessDenied } from "@/components/layout/access-denied";
import { Badge } from "@/components/ui/badge";
import { PageHeader } from "@/components/layout/page-header";
import { formatDate } from "@/lib/dates/format";
import { db } from "@/lib/db/client";
import { legalMailArchivePreviewEnabled } from "@/lib/legalmail-archive-preview";
import { NOTICE_KIND_LABEL, NOTICE_STATUS_LABEL } from "@/modules/inbox/schemas";
import { visibility } from "@/server/services/notice.service";
import { requireTenant } from "@/server/session";

export const metadata: Metadata = { title: "Detalhe da intimação" };

export default async function JudicialInboxNoticePage({ params }: { params: Promise<{ id: string }> }) {
  const { ctx } = await requireTenant();
  if (!legalMailArchivePreviewEnabled()) return <AccessDenied />;
  if (!ctx.isOwner && !ctx.permissions.has("inbox:read")) return <AccessDenied />;

  const { id } = await params;
  if (!/^[0-9a-f-]{36}$/i.test(id)) notFound();
  const notice = await db.courtNotice.findFirst({
    where: {
      AND: [
        { id, organizationId: ctx.organizationId, deletedAt: null, status: { in: ["NEW", "DISTRIBUTED"] } },
        visibility(ctx),
      ],
    },
    select: {
      title: true,
      content: true,
      kind: true,
      status: true,
      caseNumber: true,
      court: true,
      receivedAt: true,
      publishedAt: true,
      case: { select: { id: true, title: true, subject: true, area: true } },
    },
  });
  if (!notice) notFound();

  const pageTitle = notice.case?.title ?? notice.title;
  const caseSubject = notice.case?.subject || notice.case?.area || "Intimação judicial";

  return (
    <div className="mx-auto max-w-5xl">
      <PageHeader
        title={pageTitle}
        description={caseSubject}
        actions={<Link href="/caixa-de-entrada/entrada" className="inline-flex items-center gap-2 rounded-lg border border-border px-3 py-2 text-sm hover:bg-surface-2"><ArrowLeft className="h-4 w-4" aria-hidden />Voltar à entrada</Link>}
      />

      <div className="mb-5 flex flex-wrap items-center gap-2">
        <Badge tone={notice.status === "DISTRIBUTED" ? "info" : "warning"}>{NOTICE_STATUS_LABEL[notice.status]}</Badge>
        <Badge>{NOTICE_KIND_LABEL[notice.kind]}</Badge>
      </div>

      <section className="rounded-2xl border border-border bg-surface p-5 shadow-sm sm:p-7">
        <h2 className="text-lg font-semibold">Dados da publicação</h2>
        <dl className="mt-4 grid gap-x-8 gap-y-4 border-b border-border pb-5 text-sm sm:grid-cols-2">
          <div><dt className="text-muted">Título</dt><dd className="mt-1 font-medium">{notice.title}</dd></div>
          <div><dt className="text-muted">Tipo</dt><dd className="mt-1">{NOTICE_KIND_LABEL[notice.kind]}</dd></div>
          <div><dt className="text-muted">Processo</dt><dd className="mt-1">{notice.caseNumber ?? "Sem número informado"}</dd></div>
          <div><dt className="text-muted">Tribunal</dt><dd className="mt-1">{notice.court ?? "Não informado"}</dd></div>
          <div><dt className="text-muted">Recebida</dt><dd className="mt-1">{formatDate(notice.receivedAt, ctx.timezone)}</dd></div>
          <div><dt className="text-muted">Publicada</dt><dd className="mt-1">{notice.publishedAt ? formatDate(notice.publishedAt, ctx.timezone) : "Não informada"}</dd></div>
        </dl>

        <h2 className="mt-5 text-lg font-semibold">Conteúdo</h2>
        <div className="mt-3 whitespace-pre-wrap break-words rounded-xl bg-surface-2 p-4 text-sm leading-6 text-fg">{notice.content}</div>

        {notice.case ? <Link href={`/processos/${notice.case.id}`} className="mt-5 inline-flex items-center gap-2 text-sm font-medium text-primary-text hover:underline">Abrir processo vinculado <ExternalLink className="h-4 w-4" aria-hidden /></Link> : null}
        <p className="mt-6 border-t border-border pt-4 text-xs text-muted">Prévia local somente para leitura. Nenhuma ciência, movimentação ou providência é registrada nesta tela.</p>
      </section>
    </div>
  );
}
