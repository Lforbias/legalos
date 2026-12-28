import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { AccessDenied } from "@/components/layout/access-denied";
import { PageHeader } from "@/components/layout/page-header";
import { RecordBackLink } from "@/components/layout/record-back-link";
import { Alert } from "@/components/ui/alert";
import { buttonVariants } from "@/components/ui/button";
import { Card, CardBody, CardHeader } from "@/components/ui/card";
import { NotFoundError } from "@/lib/permissions/check";
import { uuidSchema } from "@/lib/validation/common";
import { ClosingForm } from "@/modules/cases/closing-form";
import { can } from "@/server/context";
import { isClosing } from "@/server/services/case-closing.service";
import { getClosing } from "@/server/services/case.service";
import { requireTenant } from "@/server/session";

export const metadata: Metadata = { title: "Encerrar processo" };

export default async function CloseCasePage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ situacao?: string }> }) {
  const { ctx } = await requireTenant();
  if (!can(ctx, "cases:write")) return <AccessDenied />;
  const id = uuidSchema.safeParse((await params).id);
  if (!id.success) notFound();
  const data = await getClosing(ctx, id.data).catch((e) => (e instanceof NotFoundError ? null : Promise.reject(e)));
  if (!data) notFound();
  const { kase, ends } = data;
  const status = (await searchParams).situacao === "ARCHIVED" ? "ARCHIVED" : "CLOSED";

  return (
    <div className="mx-auto max-w-3xl space-y-4">
      <RecordBackLink href={`/processos/${kase.id}`}>{kase.title}</RecordBackLink>
      <PageHeader title={status === "ARCHIVED" ? "Arquivar processo" : "Encerrar processo"} description="Antes de fechar, confira o que ainda está solto." />
      {!isClosing(kase.status, status) ? <Alert tone="warning">Este processo já está encerrado ou arquivado. Para reabrir, mude a situação no menu Ações.</Alert> : (
        <>
          <Card data-testid="closing-ends">
            <CardHeader title="Pontas soltas" />
            <CardBody className="space-y-3 text-sm">
              {ends.length === 0 ? <p>O sistema não encontrou pendências registradas neste processo.</p> : ends.map((g) => (
                <div key={g.key}>
                  <Link href={g.href} className="font-medium underline-offset-2 hover:underline">{g.label} ({g.count})</Link>
                  {g.items ? (
                    <ul className="ml-4 list-disc text-muted">
                      {g.items.slice(0, 10).map((t, i) => <li key={i}>{t}</li>)}
                      {g.count > Math.min(g.items.length, 10) ? <li>e mais {g.count - Math.min(g.items.length, 10)}</li> : null}
                    </ul>
                  ) : null}
                </div>
              ))}
              <p className="text-xs text-muted">O sistema não vê: despesa ou honorário sem vínculo com o processo, percentual combinado fora do cadastro, conta que você não lançou e original que ninguém anotou.</p>
            </CardBody>
          </Card>
          {can(ctx, "documents:write") ? (
            <Card>
              <CardHeader title="Carta de encerramento" description="Use um modelo do próprio escritório. Nada é enviado ao cliente sozinho." />
              <CardBody><Link href={`/documentos/gerar?processo=${kase.id}`} className={buttonVariants({ variant: "secondary", size: "sm" })}>Gerar carta a partir de um modelo</Link></CardBody>
            </Card>
          ) : null}
          <Card><CardBody><ClosingForm caseId={kase.id} status={status} hasLooseEnds={ends.length > 0} /></CardBody></Card>
        </>
      )}
    </div>
  );
}
