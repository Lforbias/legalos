import Link from "next/link";
import { Download } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardBody, CardHeader } from "@/components/ui/card";
import { Textarea } from "@/components/ui/form";
import { formatDate } from "@/lib/dates/format";
import { formatYmd } from "@/lib/dates/ymd";
import { formatBytes } from "@/lib/format/phone";
import { formatCnj } from "@/lib/validation/br-documents";
import { CASE_STATUS_LABEL } from "@/modules/cases/schemas";
import { MyMessageForm, MyPendingActions } from "@/modules/portal/plus-ui";
import type { approvedUpdatesForPortalCase, listMyMessages, listMyPendings } from "@/server/services/portal-plus.service";
import type { getPortalCase, listPortalCases, listPortalDocuments } from "@/server/services/portal.service";

/**
 * Telas do portal do cliente. Com `previewBase` (prévia do escritório) o conteúdo é o mesmo, mas nada é acionável:
 * sem formulários, sem download e com os links apontando para dentro da própria prévia.
 */
type Home = {
  cases: Awaited<ReturnType<typeof listPortalCases>>;
  documents: Awaited<ReturnType<typeof listPortalDocuments>>;
  pendings: Awaited<ReturnType<typeof listMyPendings>>;
  messages: Awaited<ReturnType<typeof listMyMessages>>;
};

function DownloadButton({ id, name, previewBase }: { id: string; name: string; previewBase?: string }) {
  const style = "inline-flex h-8 items-center gap-1.5 rounded-md border border-border bg-surface-2 px-3 text-sm";
  const content = <><Download className="h-3.5 w-3.5" aria-hidden /> Baixar</>;
  return previewBase
    ? <button type="button" disabled title="Desativado na prévia" className={`${style} cursor-not-allowed opacity-50`} aria-label={`Baixar ${name}`}>{content}</button>
    : <a href={`/api/portal/documents/${id}`} className={`${style} hover:bg-surface-3`} aria-label={`Baixar ${name}`}>{content}</a>;
}

export function PortalHomeView({ cases, documents, pendings, messages, tz, previewBase }: Home & { tz: string; previewBase?: string }) {
  return (
    <div className="space-y-6">
      <h1 className="text-xl font-semibold tracking-tight">Seus processos e documentos</h1>
      {pendings.length > 0 ? (
        <Card>
          <CardHeader title="O que o escritório precisa de você" description="Pendências para o andamento do seu caso." />
          <ul className="divide-y divide-border">
            {pendings.map((p) => (
              <li key={p.id} className="flex flex-wrap items-center justify-between gap-2 px-4 py-3 text-sm">
                <span>{p.title}{p.description ? <span className="block text-xs text-muted">{p.description}</span> : null}{p.dueDate ? <span className="block text-xs text-muted">Até {formatYmd(p.dueDate.toISOString().slice(0, 10))}</span> : null}</span>
                {p.status !== "OPEN" ? <Badge>Aguardando conferência da equipe</Badge> : previewBase ? <Button className="min-h-10" size="sm" variant="secondary" disabled>Já fiz</Button> : <MyPendingActions id={p.id} />}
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
                <Link href={`${previewBase ?? "/portal"}/processos/${c.id}`} prefetch={previewBase ? false : undefined} className="text-sm font-medium text-primary-text hover:underline">{c.title}</Link>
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
              <DownloadButton id={d.id} name={d.name} previewBase={previewBase} />
            </li>
          ))}
        </ul>
      </Card>
      <Card>
        <CardHeader title="Falar com a equipe" description="Escreva sua dúvida. A equipe responde por aqui." />
        <div className="space-y-3 p-4">
          {messages.length === 0 ? <p className="py-3 text-center text-sm text-muted">Nenhuma mensagem ainda. Escreva abaixo; a resposta da equipe aparece aqui.</p> : null}
          {messages.map((m) => (
            <div key={m.id} className={`max-w-[85%] rounded-lg px-3 py-2 text-sm ${m.fromClient ? "ml-auto bg-primary/10" : "bg-surface-2"}`}>
              <p className="whitespace-pre-wrap">{m.body}</p>
              <p className="mt-1 text-[11px] text-muted">{m.fromClient ? "Você" : "Equipe"} · {formatDate(m.createdAt, tz)}</p>
            </div>
          ))}
          {previewBase ? (
            <div className="space-y-2">
              <Textarea disabled rows={3} aria-label="Sua mensagem para a equipe" placeholder="Escreva sua dúvida ou recado" />
              <Button type="button" disabled>Falar com a equipe</Button>
            </div>
          ) : <MyMessageForm />}
        </div>
      </Card>
    </div>
  );
}

export function PortalCaseView({ case: c, documents, updates, previewBase }: Awaited<ReturnType<typeof getPortalCase>> & { updates: Awaited<ReturnType<typeof approvedUpdatesForPortalCase>>; previewBase?: string }) {
  return (
    <div className="space-y-4">
      <Link href={previewBase ?? "/portal"} prefetch={previewBase ? false : undefined} className="text-sm text-primary-text hover:underline">← Voltar</Link>
      <h1 className="text-xl font-semibold tracking-tight">{c.title} <Badge>{CASE_STATUS_LABEL[c.status]}</Badge></h1>
      <Card>
        <CardHeader title="Resumo" />
        <CardBody className="space-y-1 text-sm">
          <p><span className="text-muted">Número:</span> {c.number ? formatCnj(c.number) : "—"}</p>
          <p><span className="text-muted">Tribunal / órgão:</span> {c.court ?? "—"}{c.courtUnit ? ` · ${c.courtUnit}` : ""}</p>
          <p><span className="text-muted">Fase:</span> {c.phase ?? "—"}</p>
          <p><span className="text-muted">Assunto:</span> {c.subject ?? "—"}</p>
        </CardBody>
      </Card>
      <Card>
        <CardHeader title="Como está o seu processo" description="Textos revisados pela equipe, em linguagem simples." />
        {updates.length === 0 ? <p className="p-6 text-center text-sm text-muted">Ainda não há atualizações para mostrar.</p> : null}
        <ul className="divide-y divide-border">
          {updates.map((u) => (
            <li key={u.id} className="px-4 py-3 text-sm"><p>{u.plainText}</p><p className="mt-1 text-xs text-muted">{u.approvedAt ? formatDate(u.approvedAt, "America/Sao_Paulo") : ""}</p></li>
          ))}
        </ul>
      </Card>
      <Card>
        <CardHeader title="Documentos compartilhados" />
        {documents.length === 0 ? <p className="p-6 text-center text-sm text-muted">Nenhum documento compartilhado neste processo.</p> : null}
        <ul className="divide-y divide-border">
          {documents.map((d) => (
            <li key={d.id} className="flex items-center justify-between gap-2 px-4 py-3 text-sm">
              <span>{d.name} <span className="text-xs text-muted">{formatBytes(d.sizeBytes)}</span></span>
              <DownloadButton id={d.id} name={d.name} previewBase={previewBase} />
            </li>
          ))}
        </ul>
      </Card>
    </div>
  );
}
