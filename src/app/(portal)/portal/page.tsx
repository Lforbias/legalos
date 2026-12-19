import type { Metadata } from "next";
import Link from "next/link";
import { Download } from "lucide-react";
import { Alert } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Card, CardHeader } from "@/components/ui/card";
import { formatDate } from "@/lib/dates/format";
import { formatYmd } from "@/lib/dates/ymd";
import { formatBytes } from "@/lib/format/phone";
import { formatCnj } from "@/lib/validation/br-documents";
import { CASE_STATUS_LABEL } from "@/modules/cases/schemas";
import { hasPortalAccess, listPortalCases, listPortalDocuments } from "@/server/services/portal.service";
import { SignNowButton } from "@/modules/portal/signatures-ui";
import { listPortalSignatures } from "@/server/services/portal-signature.service";
import { MyMessageForm, MyPendingActions } from "@/modules/portal/plus-ui";
import { listMyMessages, listMyPendings } from "@/server/services/portal-plus.service";
import { requireTenant } from "@/server/session";

export const metadata: Metadata = { title: "Portal do cliente" };

export default async function PortalHome() {
  const { ctx, organization } = await requireTenant();
  if (!(await hasPortalAccess(ctx))) {
    return <Alert tone="warning">Seu acesso ao portal não está ativo. Entre em contato com o escritório.</Alert>;
  }
  const [cases, documents, pendings, messages, signatures] = await Promise.all([listPortalCases(ctx), listPortalDocuments(ctx), listMyPendings(ctx), listMyMessages(ctx), listPortalSignatures(ctx)]);
  const tz = organization.timezone;
  return (
    <div className="space-y-6">
      <h1 className="text-xl font-semibold tracking-tight">Seus processos e documentos</h1>
      {signatures.toSign.length > 0 ? (
        <Card data-testid="portal-to-sign">
          <CardHeader title="Para assinar" description="Documentos que o escritório enviou para você assinar eletronicamente." />
          <ul className="divide-y divide-border">
            {signatures.toSign.map((r) => (
              <li key={r.id} className="flex flex-wrap items-center justify-between gap-2 px-4 py-3">
                <div>
                  <p className="text-sm font-medium">{r.title}</p>
                  <p className="text-xs text-muted">{r.expiresAt ? `Assine até ${formatDate(r.expiresAt, tz)}` : "Sem prazo definido"}{r.others.length ? ` · também assinam: ${r.others.map((o) => `${o.name}${o.signed ? " (assinou)" : ""}`).join(", ")}` : ""}</p>
                  {!r.canSignNow ? <p className="text-xs text-muted">Ainda não é a sua vez: você será avisado.</p> : null}
                </div>
                <SignNowButton requestId={r.id} title={r.title} disabled={!r.canSignNow} />
              </li>
            ))}
          </ul>
        </Card>
      ) : null}
      {signatures.signed.length > 0 ? (
        <Card data-testid="portal-signed">
          <CardHeader title="Assinados" description="Documentos já assinados, com o PDF selado e a página de verificação." />
          <ul className="divide-y divide-border">
            {signatures.signed.map((r) => (
              <li key={r.id} className="flex flex-wrap items-center justify-between gap-2 px-4 py-3">
                <div>
                  <p className="text-sm">{r.title}</p>
                  <p className="text-xs text-muted">{r.resolvedAt ? `Assinado em ${formatDate(r.resolvedAt, tz)} · ` : ""}{formatBytes(r.sizeBytes)}</p>
                </div>
                <div className="flex items-center gap-2">
                  <a href={`/verificar/${r.id}`} target="_blank" rel="noopener noreferrer" className="text-xs text-primary-text hover:underline">Verificar autenticidade</a>
                  <a href={`/api/portal/documents/${r.documentId}`} className="inline-flex h-8 items-center gap-1.5 rounded-md border border-border bg-surface-2 px-3 text-sm hover:bg-surface-3" aria-label={`Baixar PDF assinado: ${r.title}`}>
                    <Download className="h-3.5 w-3.5" aria-hidden /> Baixar PDF assinado
                  </a>
                </div>
              </li>
            ))}
          </ul>
        </Card>
      ) : null}
      {pendings.length > 0 ? (
        <Card>
          <CardHeader title="O que o escritório precisa de você" description="Pendências para o andamento do seu caso." />
          <ul className="divide-y divide-border">
            {pendings.map((p) => (
              <li key={p.id} className="flex flex-wrap items-center justify-between gap-2 px-4 py-3 text-sm">
                <span>{p.title}{p.description ? <span className="block text-xs text-muted">{p.description}</span> : null}{p.dueDate ? <span className="block text-xs text-muted">Até {formatYmd(p.dueDate.toISOString().slice(0, 10))}</span> : null}</span>
                {p.status === "OPEN" ? <MyPendingActions id={p.id} /> : <Badge>Aguardando conferência da equipe</Badge>}
              </li>
            ))}
          </ul>
        </Card>
      ) : null}
      <Card>
        <CardHeader title="Processos" description="Resumo dos processos que o escritório compartilhou com você." />
        {cases.length === 0 ? <p className="p-6 text-center text-sm text-muted">Nenhum processo compartilhado até o momento.</p> : null}
        <ul className="divide-y divide-border">
          {cases.map((c) => (
            <li key={c.id} className="flex flex-wrap items-center justify-between gap-2 px-4 py-3">
              <div>
                <Link href={`/portal/processos/${c.id}`} className="text-sm font-medium text-primary-text hover:underline">{c.title}</Link>
                <p className="text-xs text-muted">{c.number ? formatCnj(c.number) : "Sem número"}{c.court ? ` · ${c.court}` : ""}{c.phase ? ` · ${c.phase}` : ""}</p>
              </div>
              <Badge>{CASE_STATUS_LABEL[c.status]}</Badge>
            </li>
          ))}
        </ul>
      </Card>
      <Card>
        <CardHeader title="Documentos compartilhados" />
        {documents.length === 0 ? <p className="p-6 text-center text-sm text-muted">Nenhum documento compartilhado até o momento.</p> : null}
        <ul className="divide-y divide-border">
          {documents.map((d) => (
            <li key={d.id} className="flex flex-wrap items-center justify-between gap-2 px-4 py-3">
              <div>
                <p className="text-sm">{d.name}</p>
                <p className="text-xs text-muted">{formatBytes(d.sizeBytes)}{d.sharedAt ? ` · compartilhado em ${formatDate(d.sharedAt, tz)}` : ""}{d.case ? ` · ${d.case.title}` : ""}</p>
              </div>
              <a href={`/api/portal/documents/${d.id}`} className="inline-flex h-8 items-center gap-1.5 rounded-md border border-border bg-surface-2 px-3 text-sm hover:bg-surface-3" aria-label={`Baixar ${d.name}`}>
                <Download className="h-3.5 w-3.5" aria-hidden /> Baixar
              </a>
            </li>
          ))}
        </ul>
      </Card>
    <Card>
        <CardHeader title="Falar com a equipe" description="Escreva sua dúvida. A equipe responde por aqui." />
        <div className="space-y-3 p-4">
          {messages.map((m) => (
            <div key={m.id} className={`max-w-[85%] rounded-lg px-3 py-2 text-sm ${m.fromClient ? "ml-auto bg-primary/10" : "bg-surface-2"}`}>
              <p className="whitespace-pre-wrap">{m.body}</p>
              <p className="mt-1 text-[11px] text-muted">{m.fromClient ? "Você" : "Equipe"} · {formatDate(m.createdAt, tz)}</p>
            </div>
          ))}
          <MyMessageForm />
        </div>
      </Card>
    </div>
  );
}
