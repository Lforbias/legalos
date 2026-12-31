import { BOX_AVAILABLE } from "@/lib/box-retirement";
import type { Metadata } from "next";
import Link from "next/link";
import { AccessDenied } from "@/components/layout/access-denied";
import { PageHeader } from "@/components/layout/page-header";
import { buttonVariants } from "@/components/ui/button";
import { TabsNav } from "@/components/ui/tabs-nav";
import { Card, CardBody, CardHeader } from "@/components/ui/card";
import { formatDateTime } from "@/lib/dates/format";
import { AstreaBackupForm } from "@/modules/case-import/astrea-backup-form";
import { ImportForm } from "@/modules/case-import/import-form";
import { can } from "@/server/context";
import { listImportBatches } from "@/server/services/case-import.service";
import { datajudStatus } from "@/server/services/datajud.service";
import { db } from "@/lib/db/client";
import { requireTenant } from "@/server/session";
import { plural } from "@/lib/format/plural";

export const metadata: Metadata = { title: "Importar processos" };

export default async function ImportPage({ searchParams }: { searchParams: Promise<{ aba?: string }> }) {
  const { ctx, organization } = await requireTenant();
  if (!can(ctx, "cases:write")) return <AccessDenied />;
  const dj = await datajudStatus(ctx);
  const mniCount = BOX_AVAILABLE ? await db.courtConnection.count({ where: { organizationId: ctx.organizationId, enabled: true } }) : 0;
  const batches = await listImportBatches(ctx);
  // o backup do Astrea é só do dono do escritório
  const astrea = ctx.isOwner && (await searchParams).aba === "astrea";
  return (
    <div className="mx-auto max-w-3xl space-y-4">
      <PageHeader title="Importar processos" description="Cadastre vários processos de uma vez pelo número CNJ ou traga o backup do Astrea." actions={<Link href="/processos" className={buttonVariants({ variant: "secondary" })}>Voltar aos processos</Link>} />
      {ctx.isOwner ? <TabsNav base="/processos/importar" current={astrea ? "astrea" : "numero"} tabs={[{ key: "numero", label: "Por número" }, { key: "astrea", label: "Backup do Astrea" }]} /> : null}
      {astrea ? <AstreaBackupForm /> : <ImportForm datajudReady={dj.keyConfigured && dj.orgEnabled} mniReady={mniCount > 0} canDocs={can(ctx, "documents:write")} />}
      {can(ctx, "documents:write") ? (
        <Card>
          <CardHeader title="Trazer também os arquivos" description="Depois de importar clientes e processos, envie os documentos (PDFs, Word, imagens) de uma vez: arquivos soltos, uma pasta inteira ou um ZIP. O LegalOS liga cada arquivo ao processo ou cliente certo pelo número do processo, CPF/CNPJ ou nome da pasta." action={<Link href="/documentos/importar" className={buttonVariants({ variant: "secondary", size: "sm" })}>Enviar documentos em lote</Link>} />
        </Card>
      ) : null}
      {batches.length ? (
        <Card>
          <CardHeader title="Importações anteriores" />
          <CardBody>
            <ul className="divide-y divide-border text-sm">
              {batches.map((b) => (
                <li key={b.id} className="flex items-center justify-between py-2">
                  <Link href={`/processos/importar/${b.id}`} className="text-primary-text hover:underline">{formatDateTime(b.createdAt, organization.timezone)}</Link>
                  <span className="text-xs text-muted">{b._count.items} {plural(b._count.items, "número", "números")}</span>
                </li>
              ))}
            </ul>
          </CardBody>
        </Card>
      ) : null}
    </div>
  );
}
