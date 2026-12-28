import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { AccessDenied } from "@/components/layout/access-denied";
import { RecordBackLink } from "@/components/layout/record-back-link";
import { Alert } from "@/components/ui/alert";
import { buttonVariants } from "@/components/ui/button";
import { Card, CardBody, CardHeader } from "@/components/ui/card";
import { formatYmd } from "@/lib/dates/ymd";
import { formatPhone } from "@/lib/format/phone";
import { NotFoundError } from "@/lib/permissions/check";
import { uuidSchema } from "@/lib/validation/common";
import { ContactButtons, HearingPrepPanel } from "@/modules/agenda/hearing-prep-panel";
import { PrintButton } from "@/modules/agenda/print-button";
import { HEARING_OUTCOME_LABEL } from "@/modules/agenda/schemas";
import { can } from "@/server/context";
import { getHearingSheet } from "@/server/services/hearing-prep.service";
import { requireTenant } from "@/server/session";

export const metadata: Metadata = { title: "Modo Audiência" };

export default async function HearingModePage({ params }: { params: Promise<{ id: string }> }) {
  const { ctx } = await requireTenant();
  if (!can(ctx, "deadlines:read")) return <AccessDenied />;
  const parsed = uuidSchema.safeParse((await params).id);
  if (!parsed.success) notFound();
  const sheet = await getHearingSheet(ctx, parsed.data).catch((x) => (x instanceof NotFoundError ? null : Promise.reject(x)));
  if (!sheet) notFound();
  const { event, client, movements, documents, link } = sheet;
  const kase = sheet.case;
  const others = kase?.parties.filter((p) => !p.isOurClient).map((p) => p.name) ?? [];

  return (
    <div className="mx-auto max-w-xl space-y-4">
      <div className="print:hidden"><RecordBackLink href={`/agenda/${event.id}`}>Audiência</RecordBackLink></div>
      <header className="space-y-1">
        <p className="text-2xl font-semibold">{formatYmd(event.date)}{event.startTime ? ` · ${event.startTime}` : ""}</p>
        <h1 className="break-words text-lg">{event.title}</h1>
        {event.location ? <p className="break-words text-sm">{event.location}</p> : <p className="text-sm text-muted">Local ou link não informado.</p>}
        {link ? <a href={link} target="_blank" rel="noreferrer" className={`${buttonVariants({})} print:hidden`}>Entrar na sala virtual</a> : null}
      </header>
      {event.canceled ? <Alert tone="warning">Esta audiência está cancelada.</Alert> : null}
      <Alert tone="info" className="print:hidden">Precisa de internet: nada fica guardado no aparelho. Sem sinal no fórum, salve em PDF antes (o arquivo terá dados do cliente).</Alert>
      {sheet.copiedFrom ? <Alert tone="info" className="print:hidden">Anotações trazidas da audiência de {formatYmd(sheet.copiedFrom)}. Confira e salve.</Alert> : null}

      {client ? (
        <Card>
          <CardBody className="space-y-2">
            <p className="text-xs text-muted">Cliente</p>
            <p className="break-words font-medium">{client.name}{client.phone ? <span className="font-normal text-muted"> · {formatPhone(client.phone)}</span> : null}</p>
            <ContactButtons name={client.name} phone={client.phone} />
          </CardBody>
        </Card>
      ) : null}

      <HearingPrepPanel key={sheet.prep.version} eventId={event.id} prep={sheet.prep} canEdit={sheet.canEdit} />

      <Card>
        <CardHeader title="Resumo" />
        <CardBody className="space-y-2 text-sm">
          {kase ? (
            <>
              <p className="break-words font-medium"><Link href={`/processos/${kase.id}`}>{kase.title}</Link></p>
              <p className="break-words text-muted">{[kase.number, kase.courtUnit, kase.court].filter(Boolean).join(" · ")}</p>
              {others.length ? <p className="break-words">Outra parte: {others.join(", ")}</p> : null}
              {kase.subject ? <p className="break-words">{kase.subject}</p> : null}
              {kase.notes ? <p className="whitespace-pre-wrap break-words">{kase.notes}</p> : null}
            </>
          ) : <p className="text-muted">Sem processo vinculado.</p>}
          {event.description ? <p className="whitespace-pre-wrap break-words">{event.description}</p> : null}
        </CardBody>
      </Card>

      {kase ? (
        <Card>
          <CardHeader title="Últimos andamentos" />
          <CardBody>
            {movements.length ? (
              <ul className="space-y-3 text-sm">
                {movements.map((m) => (
                  <li key={m.id} className="break-words">
                    <p><span className="font-medium">{formatYmd(m.date)}</span> · {m.title}</p>
                    {m.description ? <p className="line-clamp-3 text-muted">{m.description}</p> : null}
                  </li>
                ))}
              </ul>
            ) : <p className="text-sm text-muted">Nenhum andamento.</p>}
          </CardBody>
        </Card>
      ) : null}

      {documents.length ? (
        <Card className="print:hidden">
          <CardHeader title="Documentos do processo" />
          <CardBody>
            <ul className="text-sm">
              {documents.map((d) => <li key={d.id}><Link href={`/documentos/${d.id}`} className="flex min-h-11 items-center break-all underline underline-offset-4">{d.name}</Link></li>)}
            </ul>
          </CardBody>
        </Card>
      ) : null}

      <div className="space-y-2 print:hidden">
        {event.outcome ? <p className="text-sm font-medium">Resultado: {HEARING_OUTCOME_LABEL[event.outcome]}</p> : null}
        {sheet.canEdit && event.happened && !event.canceled ? (
          <>
            <Link href={`/agenda/${event.id}/resultado`} className={`${buttonVariants({})} w-full`}>Saí da audiência: registrar o que aconteceu</Link>
            <p className="text-xs text-muted">Na observação, dá para falar em vez de digitar usando o microfone do teclado do celular.</p>
          </>
        ) : null}
        <PrintButton />
      </div>
    </div>
  );
}
