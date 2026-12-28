import { noticeParagraphs } from "@/lib/notices/format-text";
import { ActivityDetailsSection } from "@/modules/activities/details-section";
import Link from "next/link";
import { notFound } from "next/navigation";
import { AccessDenied } from "@/components/layout/access-denied";
import { PageHeader } from "@/components/layout/page-header";
import { RecordBackLink } from "@/components/layout/record-back-link";
import { Alert } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Card, CardBody, CardHeader } from "@/components/ui/card";
import { formatDateTime } from "@/lib/dates/format";
import { dateToYmd, formatYmd } from "@/lib/dates/ymd";
import { NotFoundError } from "@/lib/permissions/check";
import { uuidSchema } from "@/lib/validation/common";
import { EditDeadlineButton } from "@/modules/deadlines/edit-dialog";
import { DeadlineControls } from "@/modules/deadlines/deadline-controls";
import { COUNT_TYPE_LABEL, DEADLINE_STATUS_LABEL } from "@/modules/deadlines/schemas";
import { deadlineDue, DUE_BADGE, dueText, STATUS_TONE } from "@/modules/deadlines/tone";
import { can } from "@/server/context";
import { getCase } from "@/server/services/case.service";
import { listActiveMembers } from "@/server/services/members";
import { deadlineValidators, getDeadline } from "@/server/services/deadline.service";
import { requireTenant } from "@/server/session";
import { recordMetadata } from "@/server/record-metadata";

export function generateMetadata({ params }: { params: Promise<{ id: string }> }) {
  return recordMetadata("Prazo", params, async (ctx, id) => (await getDeadline(ctx, id)).title);
}

function Item({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div>
      <dt className="text-xs text-muted">{label}</dt>
      <dd className="mt-0.5 text-sm">{children || <span className="text-muted">—</span>}</dd>
    </div>
  );
}

export default async function DeadlineDetailPage({ params }: { params: Promise<{ id: string }> }) {
  const { ctx, organization } = await requireTenant();
  if (!can(ctx, "deadlines:read")) return <AccessDenied />;
  const parsed = uuidSchema.safeParse((await params).id);
  if (!parsed.success) notFound();
  const d = await getDeadline(ctx, parsed.data).catch((e) => (e instanceof NotFoundError ? null : Promise.reject(e)));
  if (!d) notFound();
  const tz = organization.timezone;
  const due = dateToYmd(d.dueDate);
  const st = deadlineDue(due, d.status, tz);
  const canWrite = can(ctx, "deadlines:write");
  const editable = canWrite && (d.status === "DRAFT" || d.status === "VALIDATED");
  const [members, kase] = editable && can(ctx, "cases:read") ? await Promise.all([listActiveMembers(ctx), getCase(ctx, d.caseId)]) : [[], null];
  const ymd = (x: Date | null) => (x ? dateToYmd(x) : "");
  const validators = d.status === "DRAFT" && !can(ctx, "deadlines:validate") ? await deadlineValidators(ctx, d.id) : [];

  return (
    <div className="mx-auto max-w-4xl">
      <RecordBackLink href="/prazos">Prazos</RecordBackLink>
      <PageHeader
        title={d.title}
        description={d.kind ?? undefined}
        actions={
          <div className="flex items-center gap-2">
            <Badge tone={STATUS_TONE[d.status]}>{DEADLINE_STATUS_LABEL[d.status]}</Badge>
            {kase ? (
              <EditDeadlineButton
                deadlineId={d.id}
                members={members.map((m) => ({ id: m.id, name: m.name }))}
                cases={[{ id: kase.id, title: kase.title, number: kase.number }]}
                clientName={kase.parties.filter((p) => p.isOurClient).map((p) => p.client?.name ?? p.name).join(", ")}
                initial={{
                  caseId: d.caseId, title: d.title, kind: d.kind ?? "", startDate: ymd(d.startDate), days: d.days ? String(d.days) : "", countType: d.countType ?? "",
                  dueDate: ymd(d.dueDate), internalDueDate: ymd(d.internalDueDate), responsibleId: d.responsibleId ?? "", notes: d.notes ?? "", calculationNote: d.calculationNote ?? "",
                }}
              />
            ) : null}
          </div>
        }
      />
      {d.status === "DRAFT" ? (
        <div className="mb-4">
          <Alert tone="warning">Este prazo ainda <strong>não foi validado</strong>. Confira a data fatal (<strong>{formatYmd(due)}</strong>), a contagem e as regras aplicáveis antes de validar.</Alert>
        </div>
      ) : null}
      <div className="grid gap-4 lg:grid-cols-3">
        <Card className="lg:col-span-2">
          <CardHeader title="Dados do prazo" />
          <CardBody>
            <dl className="grid gap-4 sm:grid-cols-2">
              <Item label="Data fatal">
                <Badge tone={DUE_BADGE[st.state]}>{formatYmd(due)}</Badge> {dueText(st.state, st.days) ? <span className="ml-1 text-xs text-muted">{dueText(st.state, st.days)}</span> : null}
              </Item>
              <Item label="Prazo interno">{d.internalDueDate ? formatYmd(dateToYmd(d.internalDueDate)) : null}</Item>
              <Item label="Processo"><Link className="hover:underline" href={`/processos/${d.case.id}`}>{d.case.title}</Link></Item>
              <Item label="Responsável">{d.responsibleName}</Item>
              <Item label="Início da contagem">{d.startDate ? formatYmd(dateToYmd(d.startDate)) : null}</Item>
              <Item label="Contagem">{d.days && d.countType ? `${d.days} ${COUNT_TYPE_LABEL[d.countType].toLowerCase()}` : null}</Item>
              <div className="sm:col-span-2"><Item label="Observações">{d.notes ? <span className="whitespace-pre-wrap">{d.notes}</span> : null}</Item></div>
            </dl>
            {d.calculationNote ? (
              <details className="mt-4">
                <summary className="cursor-pointer text-sm font-medium">Ver memória do cálculo</summary>
                <p className="mt-2 whitespace-pre-wrap text-sm text-muted">{d.calculationNote}</p>
              </details>
            ) : null}
          </CardBody>
        </Card>
        {/* prazo a validar: no celular as ações vêm logo abaixo do aviso, antes dos dados */}
        <div className={d.status === "DRAFT" ? "space-y-4 max-lg:contents" : "space-y-4"}>
          <Card className={d.status === "DRAFT" ? "max-lg:order-first" : undefined}>
            <CardHeader title="Ações" />
            <CardBody>
              <DeadlineControls validators={validators.map((v) => ({ name: v.name, responsible: v.responsible }))} id={d.id} status={d.status} canWrite={canWrite} canValidate={can(ctx, "deadlines:validate")} dueDate={due} caseTitle={d.case.title} counting={d.days && d.countType ? `${d.days} ${COUNT_TYPE_LABEL[d.countType].toLowerCase()}${d.startDate ? ` a partir de ${formatYmd(dateToYmd(d.startDate))}` : ""}` : null} />
            </CardBody>
          </Card>
          <Card>
            <CardHeader title="Histórico" />
            <CardBody className="space-y-1 text-xs text-muted">
              <p>Cadastrado{d.createdByName ? ` por ${d.createdByName}` : ""} em {formatDateTime(d.createdAt, tz)}</p>
              {d.validatedAt ? <p>Validado{d.validatedByName ? ` por ${d.validatedByName}` : ""} em {formatDateTime(d.validatedAt, tz)}</p> : null}
              {d.fulfilledAt ? <p>Cumprido em {formatDateTime(d.fulfilledAt, tz)}</p> : null}
              {d.reopened.map((r) => <p key={r.at.toISOString()}>Reaberto{r.by ? ` por ${r.by}` : ""} em {formatDateTime(r.at, tz)}: {r.reason}</p>)}
            </CardBody>
          </Card>
        </div>
      </div>
      {d.sourceNotice && can(ctx, "cases:read") ? (
        <Card className="mt-4">
          <CardHeader title="Publicação que originou o prazo" description={d.sourceNotice.title} />
          <CardBody>
            <div className="max-h-80 max-w-[72ch] space-y-3 overflow-y-auto break-words text-sm leading-7">{noticeParagraphs(d.sourceNotice.content).map((p, i) => <p key={i}>{p}</p>)}</div>
            <Link href={`/escritorio/juridico/publicacoes/${d.sourceNotice.id}`} className="mt-3 inline-block text-xs font-medium text-primary-text hover:underline">Abrir a publicação</Link>
          </CardBody>
        </Card>
      ) : null}
      <ActivityDetailsSection ctx={ctx} kind="DEADLINE" id={d.id} />
    </div>
  );
}
