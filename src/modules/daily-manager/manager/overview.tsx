import Link from "next/link";
import { Alert } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Card, CardBody, CardHeader } from "@/components/ui/card";
import { formatDateTime } from "@/lib/dates/format";
import { can, type TenantContext } from "@/server/context";
import { managerOverview, type RiskKind } from "@/server/services/manager-overview.service";

const RISK: Record<RiskKind, { label: string; tone: "danger" | "warning" | "neutral" }> = {
  deadline: { label: "Data chegando", tone: "danger" },
  complaint: { label: "Possível reclamação", tone: "warning" },
  nps: { label: "Nota baixa", tone: "warning" },
  silent: { label: "Cliente sumido", tone: "neutral" },
};

const Conversation = ({ id, name }: { id: string; name: string }) => (
  <Link className="font-medium underline" href={`/atendimento?c=${id}`}>{name}</Link>
);

export async function OverviewTab({ ctx }: { ctx: TenantContext }) {
  if (!can(ctx, "whatsapp:manage")) return <Alert tone="info">A visão geral é só de quem administra o WhatsApp.</Alert>;
  const o = await managerOverview(ctx);
  const oldest = o.waiting[0];
  return (
    <div className="space-y-5">
      <p className="flex flex-wrap gap-4 text-sm">
        <Link className="underline" href="/atendimento/painel">Painel do atendimento</Link>
        <Link className="underline" href="/atendimento/relatorios">Relatórios</Link>
      </p>

      <Card>
        <CardHeader title={`Clientes esperando resposta: ${o.waiting.length}`} description="Tempo corrido desde a primeira mensagem sem resposta de uma pessoa. Toque numa faixa para ver quem é." />
        <CardBody className="space-y-2 text-sm">
          {oldest && <p>Esperando há mais tempo: <Conversation id={oldest.conversationId} name={oldest.name} />, desde {formatDateTime(oldest.since, ctx.timezone)}. Sem responsável: {o.unassigned}.</p>}
          {o.bands.map((b) => (
            <details key={b.key} className="rounded-lg border border-border px-3">
              <summary className="cursor-pointer py-2">{b.label}: <strong>{b.items.length}</strong></summary>
              <ul className="space-y-2 pb-3">
                {b.items.map((w) => (
                  <li key={w.conversationId}><Conversation id={w.conversationId} name={w.name} /> <span className="text-muted">· desde {formatDateTime(w.since, ctx.timezone)} · {w.assignee ?? "sem responsável"}</span></li>
                ))}
                {!b.items.length && <li className="text-muted">Ninguém nesta faixa.</li>}
              </ul>
            </details>
          ))}
        </CardBody>
      </Card>

      <Card>
        <CardHeader title={`Radar de riscos: ${o.risks.length}`} description={`Conversas que pedem um olhar. "Possível" é palavra encontrada na mensagem: confira antes de agir.${o.showsDates ? "" : " Prazos e audiências não aparecem para o seu perfil."}`} />
        <ul className="divide-y divide-border text-sm">
          {o.risks.map((r) => (
            <li key={r.key} className="space-y-1 px-5 py-3">
              <div className="flex flex-wrap items-center gap-2"><Badge tone={RISK[r.kind].tone}>{RISK[r.kind].label}</Badge><Conversation id={r.conversationId} name={r.name} /></div>
              <p className="text-muted">{r.reason}</p>
              {r.excerpt && <p className="break-words">“{r.excerpt}”</p>}
            </li>
          ))}
          {!o.risks.length && <li className="px-5 py-3 text-muted">Nenhum risco encontrado.</li>}
        </ul>
      </Card>

      <Card>
        <CardHeader title={`Prometemos voltar e não voltamos: ${o.promises.length + o.followUps.length}`} description="Possíveis promessas sem outra mensagem da equipe depois de um dia útil (últimos 14 dias), e lembretes vencidos." />
        <ul className="divide-y divide-border text-sm">
          {o.promises.map((p) => (
            <li key={p.conversationId} className="space-y-1 px-5 py-3">
              <div className="flex flex-wrap items-center gap-2"><Badge tone="warning">Possível promessa</Badge><Conversation id={p.conversationId} name={p.name} /></div>
              <p className="break-words">“{p.excerpt}”</p>
              <p className="text-muted">{p.author ?? "Enviada pelo celular"} · há {p.days} dia(s)</p>
            </li>
          ))}
          {o.followUps.map((f) => (
            <li key={f.id} className="space-y-1 px-5 py-3">
              <div className="flex flex-wrap items-center gap-2"><Badge tone="danger">Lembrete vencido</Badge><Conversation id={f.conversationId} name={f.name} /></div>
              <p className="break-words text-muted">{f.note} · era para {formatDateTime(f.dueAt, ctx.timezone)}</p>
            </li>
          ))}
          {!o.promises.length && !o.followUps.length && <li className="px-5 py-3 text-muted">Nada prometido sem retorno.</li>}
        </ul>
      </Card>
    </div>
  );
}
