import type { Metadata } from "next";
import { AccessDenied } from "@/components/layout/access-denied";
import { PageHeader } from "@/components/layout/page-header";
import { EMPTY_TEMPLATE, TEMPLATE_STARTERS } from "@/modules/templates/schemas";
import { TemplateForm } from "@/modules/templates/template-form";
import { can } from "@/server/context";
import { listSnippets } from "@/server/services/snippet.service";
import { requireTenant } from "@/server/session";

export const metadata: Metadata = { title: "Novo modelo" };

const UUID = /^[0-9a-f-]{36}$/i;

export default async function NewTemplatePage({ searchParams }: { searchParams: Promise<{ exemplo?: string; voltar?: string; processo?: string; cliente?: string }> }) {
  const { ctx } = await requireTenant();
  if (!can(ctx, "templates:manage")) return <AccessDenied />;
  const snippets = (await listSnippets(ctx)).filter((x) => x.active).map((x) => ({ slug: x.slug, name: x.name }));
  const sp = await searchParams;
  const initial = sp.exemplo === "contrato" || sp.exemplo === "procuracao" ? TEMPLATE_STARTERS[sp.exemplo] : EMPTY_TEMPLATE;
  let returnTo: string | undefined;
  if (sp.voltar === "gerar") {
    const q = new URLSearchParams();
    if (UUID.test(sp.processo ?? "")) q.set("processo", sp.processo!);
    if (UUID.test(sp.cliente ?? "")) q.set("cliente", sp.cliente!);
    returnTo = `/documentos/gerar?${q.toString()}`;
  }
  return (
    <div className="mx-auto max-w-5xl">
      <PageHeader title="Novo modelo" />
      <TemplateForm initial={initial} snippets={snippets} returnTo={returnTo} />
    </div>
  );
}
