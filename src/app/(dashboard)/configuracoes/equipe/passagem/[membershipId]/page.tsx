import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { AccessDenied } from "@/components/layout/access-denied";
import { formatDate } from "@/lib/dates/format";
import { addDays, formatYmd, todayYmd } from "@/lib/dates/ymd";
import { NotFoundError } from "@/lib/permissions/check";
import { HandoffForm } from "@/modules/team/handoff-form";
import { can } from "@/server/context";
import { handoffOverview } from "@/server/services/handoff.service";
import { requireTenant } from "@/server/session";
import { uuidSchema } from "@/lib/validation/common";
import { plural } from "@/lib/format/plural";

export const metadata: Metadata = { title: "Passagem de carteira" };

export default async function HandoffPage({ params }: { params: Promise<{ membershipId: string }> }) {
  const { ctx, organization } = await requireTenant();
  if (!can(ctx, "members:manage") || !can(ctx, "organization:manage")) return <AccessDenied />;
  const id = uuidSchema.safeParse((await params).membershipId);
  if (!id.success) notFound();
  const data = await handoffOverview(ctx, id.data).catch((e) => {
    if (e instanceof NotFoundError) notFound();
    throw e;
  });
  const due = (d: Date | null) => (d ? formatYmd(d.toISOString().slice(0, 10)) : "sem data");
  const caseName = (c: { number: string | null; title: string } | null) => (c ? [c.number, c.title].filter(Boolean).join(" · ") : "Sem processo");

  return (
    <div className="space-y-4">
      <div>
        <Link href="/configuracoes/equipe" className="text-sm text-primary-text hover:underline">← Equipe</Link>
        <h2 className="mt-1 text-lg font-semibold">Passagem de carteira: {data.member.user.name}</h2>
        <p className="text-sm text-muted">Processos em que a pessoa é responsável, prazos, tarefas, compromissos futuros e publicações em aberto. Cada passagem fica registrada na auditoria.</p>
      </div>
      <HandoffForm
        membershipId={data.member.id}
        minReturn={addDays(todayYmd(ctx.timezone), 1)}
        substitutes={data.substitutes}
        groups={[
          { type: "case", label: "Processos", items: data.cases.map((c) => ({ id: c.id, title: caseName(c), detail: "Responsável pelo processo", confidential: c.confidential })) },
          { type: "deadline", label: "Prazos", items: data.deadlines.map((d) => ({ id: d.id, title: d.title, detail: `${due(d.dueDate)} · ${caseName(d.case)}`, confidential: d.case.confidential })) },
          { type: "task", label: "Tarefas", items: data.tasks.map((t) => ({ id: t.id, title: t.title, detail: `${due(t.dueDate)} · ${caseName(t.case)}`, confidential: !!t.case?.confidential })) },
          { type: "event", label: "Audiências e compromissos", items: data.events.map((e) => ({ id: e.id, title: e.title, detail: `${formatDate(e.startsAt, organization.timezone)} · ${caseName(e.case)}`, confidential: !!e.case?.confidential })) },
          { type: "notice", label: "Publicações", items: data.notices.map((n) => ({ id: n.id, title: n.title, detail: `recebida em ${due(n.receivedAt)} · ${caseName(n.case)}`, confidential: !!n.case?.confidential })) },
        ]}
        history={data.history.map((h) => ({
          id: h.id,
          text: `${formatDate(h.createdAt, organization.timezone)} · ${h.kind === "VACATION" ? "Férias" : "Saída"} · ${h.count} ${plural(h.count, "item", "itens")} para ${h.to.join(", ")} · por ${h.by}`,
          status: h.kind !== "VACATION" ? null : h.returnedAt ? `Devolvida em ${formatDate(h.returnedAt, organization.timezone)}` : `${h.overdue ? "Volta prevista era" : "Volta em"} ${formatYmd(h.returnOn!)}`,
          canReturn: h.kind === "VACATION" && !h.returnedAt,
        }))}
      />
    </div>
  );
}
