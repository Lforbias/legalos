import type { Metadata } from "next";
import Link from "next/link";
import { FilePlus2, LayoutTemplate, Upload } from "lucide-react";
import { AccessDenied } from "@/components/layout/access-denied";
import { PageHeader } from "@/components/layout/page-header";
import { Badge } from "@/components/ui/badge";
import { buttonVariants as bv } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input, Select } from "@/components/ui/form";
import { formatDateTime } from "@/lib/dates/format";
import { formatBytes } from "@/lib/format/phone";
import { DOCUMENT_CATEGORIES, DOCUMENT_CATEGORY_LABEL, type DocumentCategory } from "@/modules/documents/schemas";
import { can } from "@/server/context";
import { listRepository } from "@/server/services/document.service";
import { countPendingTexts, searchDocumentContent } from "@/server/services/document-text.service";
import { DocumentUploadBox } from "@/modules/documents/upload-box";
import { ExtractPendingButton } from "@/modules/documents/text-panel";
import { requireTenant } from "@/server/session";
import { plural } from "@/lib/format/plural";
import { DocumentTabs } from "@/modules/documents/section-tabs";

export const metadata: Metadata = { title: "Documentos" };

type SP = { q?: string; categoria?: string; origem?: string; conteudo?: string };

export default async function DocumentsPage({ searchParams }: { searchParams: Promise<SP> }) {
  const { ctx, organization } = await requireTenant();
  if (!can(ctx, "documents:read")) return <AccessDenied />;
  const sp = await searchParams;
  const scope = sp.origem === "case" || sp.origem === "client" ? sp.origem : undefined;
  // uma busca só: o mesmo termo procura no nome e dentro do texto (`conteudo` é o endereço antigo)
  const term = (sp.q?.trim() || sp.conteudo?.trim()) ?? "";
  const filtered = Boolean(term || sp.categoria || scope);
  const result = await listRepository(ctx, { q: term || undefined, category: sp.categoria, scope });
  const content = term.length >= 3 ? await searchDocumentContent(ctx, term) : null;
  const canWrite = can(ctx, "documents:write");
  const canTemplates = can(ctx, "templates:manage");
  const pendingTexts = canWrite ? await countPendingTexts(ctx) : 0;

  return (
    <div className="mx-auto max-w-7xl">
      <DocumentTabs current="/documentos" />
      <PageHeader
        title="Documentos"
        description="Repositório privado do escritório. Envie arquivos pela ficha do processo ou do cliente, ou vários de uma vez em Enviar em lote; documentos de processos sigilosos só aparecem para quem pode ver o processo."
        actions={
          <div className="flex flex-wrap gap-2">
            <Link href="/documentos/modelos" className={bv({ variant: "secondary" })}>
              <LayoutTemplate className="h-4 w-4" aria-hidden /> {canTemplates ? "Modelos" : "Ver modelos"}
            </Link>
            {canWrite ? (
              <Link href="/documentos/importar" className={bv({ variant: "secondary" })}>
                <Upload className="h-4 w-4" aria-hidden /> Enviar em lote
              </Link>
            ) : null}
            {canWrite ? (
              <Link href="/documentos/classificar" className={bv({ variant: "secondary" })}>
                {can(ctx, "ai:use") ? "Classificar com IA" : "Classificar documentos"}
              </Link>
            ) : null}
            {canWrite ? (
              <Link href="/documentos/gerar" className={bv({})}>
                <FilePlus2 className="h-4 w-4" aria-hidden /> Gerar de modelo
              </Link>
            ) : null}
          </div>
        }
      />
      {canWrite ? <DocumentUploadBox canClients={can(ctx, "clients:read")} canCases={can(ctx, "cases:read")} /> : null}
      <form key={`${term}|${sp.categoria ?? ""}|${scope ?? ""}`} method="get" role="search" aria-label="Filtrar documentos" className="mb-4 flex flex-wrap items-center gap-2">
        <label htmlFor="q" className="sr-only">Buscar pelo nome ou pelo texto</label>
        <Input id="q" name="q" defaultValue={term} placeholder="Buscar por nome ou texto…" className="w-72" />
        <label htmlFor="categoria" className="sr-only">Categoria</label>
        <Select id="categoria" name="categoria" defaultValue={sp.categoria ?? ""} className="w-52">
          <option value="">Todas as categorias</option>
          {DOCUMENT_CATEGORIES.map((c) => (
            <option key={c} value={c}>{DOCUMENT_CATEGORY_LABEL[c]}</option>
          ))}
        </Select>
        <label htmlFor="origem" className="sr-only">Origem</label>
        <Select id="origem" name="origem" defaultValue={scope ?? ""} className="w-56">
          <option value="">Processos e clientes</option>
          <option value="case">Só de processos</option>
          <option value="client">Só de clientes</option>
        </Select>
        <button type="submit" className={bv({ variant: "secondary" })}>Buscar</button>
        {filtered ? <Link href="/documentos" className={bv({ variant: "ghost" })}>Limpar</Link> : null}
      </form>
      {canWrite && pendingTexts > 0 ? <div className="mb-4 flex flex-wrap items-center gap-2 text-xs text-muted">{pendingTexts} documento(s) antigo(s) ainda sem leitura do texto. <ExtractPendingButton /></div> : null}
      {content ? (
        <Card className="mb-4">
          <div className="border-b border-border px-4 py-2.5 text-sm font-medium" data-testid="content-count">{content.length} {plural(content.length, "documento", "documentos")} com “{term}” dentro do texto</div>
          <ul className="divide-y divide-border">
            {content.map((h) => (
              <li key={h.id} className="px-4 py-3">
                <Link href={`/documentos/${h.id}`} className="text-sm font-medium text-primary-text hover:underline">{h.name}</Link>
                <p className="text-xs text-muted">{h.caseTitle ? `Processo: ${h.caseTitle}` : h.clientName ? `Cliente: ${h.clientName}` : ""}</p>
                <p className="mt-1 text-xs">{h.snippet}</p>
              </li>
            ))}
          </ul>
        </Card>
      ) : null}
      {result.truncated ? <p className="mb-2 text-xs text-warning">Mostrando os 200 mais recentes de {result.total} documentos. Refine a busca.</p> : null}
      {result.items.length === 0 ? (
        <Card className="p-10 text-center text-sm text-muted">
          <p>{term ? `Nada encontrado no nome para “${term}”.` : filtered ? "Nada encontrado com estes filtros." : "Nenhum documento encontrado."}</p>
          {filtered ? <Link href="/documentos" className={`${bv({ variant: "secondary", size: "sm" })} mt-3`}>Limpar busca e filtros</Link> : null}
        </Card>
      ) : (
        <Card className="overflow-x-auto">
          <table className="w-full text-sm">
            <caption className="sr-only">Lista de documentos</caption>
            <thead>
              <tr className="border-b border-border text-left text-xs text-muted">
                <th scope="col" className="px-4 py-2 font-medium">Documento</th>
                <th scope="col" className="px-3 py-2 font-medium">Vinculado a</th>
                <th scope="col" className="px-3 py-2 font-medium">Categoria</th>
                <th scope="col" className="px-3 py-2 font-medium">Versão</th>
                <th scope="col" className="px-3 py-2 font-medium">Atualizado</th>
              </tr>
            </thead>
            <tbody>
              {result.items.map((d) => (
                <tr key={d.id} className="border-b border-border last:border-0">
                  <td className="px-4 py-2">
                    <Link href={`/documentos/${d.id}`} className="font-medium text-primary-text hover:underline">{d.name}</Link>
                    <p className="text-xs text-muted">{formatBytes(d.sizeBytes)}</p>
                  </td>
                  <td className="px-3 py-2">
                    {d.case ? <Link href={`/processos/${d.case.id}`} className="hover:underline">{d.case.title}</Link> : d.client ? <Link href={`/clientes/${d.client.id}`} className="hover:underline">{d.client.name}</Link> : <span className="text-muted">Sem vínculo (só você vê)</span>}
                  </td>
                  <td className="px-3 py-2">{d.category ? <Badge>{DOCUMENT_CATEGORY_LABEL[d.category as DocumentCategory] ?? d.category}</Badge> : <span className="text-muted">—</span>}</td>
                  <td className="px-3 py-2">v{d.currentVersion}</td>
                  <td className="px-3 py-2 text-xs text-muted">{formatDateTime(d.updatedAt, organization.timezone)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </Card>
      )}
    </div>
  );
}
