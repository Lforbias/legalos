import Link from "next/link";
import { notFound } from "next/navigation";
import { ArrowLeft, ExternalLink, ShieldCheck } from "lucide-react";
import { formatDateTime } from "@/lib/dates/format";
import { NotFoundError } from "@/lib/permissions/check";
import { PrintButton } from "@/modules/judicial/central-list";
import { can } from "@/server/context";
import { noticeDossier } from "@/server/services/notice-dossier.service";
import { requireTenant } from "@/server/session";
import { plural } from "@/lib/format/plural";

export const metadata = { title: "Dossiê de diligência" };

export default async function DossiePage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const { ctx } = await requireTenant();
  if (!can(ctx, "cases:read") || !/^[0-9a-f-]{36}$/i.test(id)) notFound();
  const d = await noticeDossier(ctx, id).catch((e) => { if (e instanceof NotFoundError) notFound(); throw e; });
  const n = d.notice;
  return (
    <div className="mx-auto max-w-3xl space-y-5 print:max-w-none">
      <div className="flex items-center justify-between print:hidden">
        <Link href={`/escritorio/juridico/publicacoes/${n.id}`} className="inline-flex items-center gap-1 text-sm text-muted hover:text-fg"><ArrowLeft className="h-4 w-4" aria-hidden />Voltar para a publicação</Link>
        <PrintButton />
      </div>
      <header className="border-b border-border pb-4">
        <p className="flex items-center gap-2 text-xs font-medium uppercase tracking-wide text-muted"><ShieldCheck className="h-4 w-4 text-success" aria-hidden />Dossiê de diligência</p>
        <h1 className="mt-1 text-xl font-semibold">{n.title}</h1>
        <dl className="mt-3 grid gap-2 text-sm sm:grid-cols-2">
          <div><dt className="text-xs text-muted">Processo</dt><dd>{n.caseNumber ?? "—"}{n.caseTitle ? ` · ${n.caseTitle}` : ""}</dd></div>
          <div><dt className="text-xs text-muted">Tribunal</dt><dd>{n.court ?? "—"}</dd></div>
          <div><dt className="text-xs text-muted">Fonte</dt><dd>{n.source}</dd></div>
          <div><dt className="text-xs text-muted">Identificador oficial</dt><dd className="break-all font-mono text-xs">{n.officialId ?? "—"}</dd></div>
        </dl>
        {n.certidao ? <a href={n.certidao} target="_blank" rel="noreferrer" className="mt-3 inline-flex items-center gap-1 text-sm font-medium text-primary-text hover:underline">Certidão oficial de publicação (CNJ)<ExternalLink className="h-3.5 w-3.5" aria-hidden /></a> : null}
      </header>

      <section>
        <h2 className="mb-3 text-base font-semibold">Linha do tempo</h2>
        <ol className="relative space-y-4 border-l border-border pl-5">
          {d.steps.map((s, i) => (
            <li key={i} className="break-inside-avoid">
              <span className="absolute -left-[5px] mt-1.5 h-2.5 w-2.5 rounded-full bg-primary" aria-hidden />
              <p className="text-xs text-muted">{formatDateTime(s.at, ctx.timezone)}</p>
              <p className="text-sm font-medium">{s.title}{s.who ? <span className="font-normal text-muted"> — {s.who}</span> : null}</p>
              {s.detail ? <p className="text-sm text-muted">{s.detail}</p> : null}
              {s.proof ? <p className="mt-0.5 break-all font-mono text-[11px] text-muted">{s.proof}</p> : null}
              {s.link && s.link.startsWith("/") ? <Link href={s.link} className="text-xs text-primary-text hover:underline print:hidden">Abrir</Link> : null}
            </li>
          ))}
        </ol>
      </section>

      <section className="break-inside-avoid">
        <h2 className="mb-2 text-base font-semibold">Texto capturado</h2>
        <p className="whitespace-pre-wrap rounded-lg border border-border p-3 text-xs leading-relaxed">{n.content}</p>
      </section>

      <footer className="border-t border-border pt-3 text-xs text-muted">
        Gerado pelo LegalOS em {formatDateTime(d.generatedAt, ctx.timezone)}{d.generatedBy ? ` por ${d.generatedBy}` : ""}. Os hashes permitem conferir que o texto não foi alterado depois da captura. {d.auditCount} {plural(d.auditCount, "registro", "registros")} de auditoria {plural(d.auditCount, "ligado", "ligados")} a esta publicação e aos prazos dela. &quot;Lida no LegalOS&quot; é leitura interna e não se confunde com ciência no tribunal.
      </footer>
    </div>
  );
}
