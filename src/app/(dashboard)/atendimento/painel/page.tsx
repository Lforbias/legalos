import type { Metadata } from "next";
import Link from "next/link";
import type { ReactNode } from "react";
import { AccessDenied } from "@/components/layout/access-denied";
import { PageHeader } from "@/components/layout/page-header";
import { CHAT_STATUS_COLORS as C } from "@/lib/whatsapp/dashboard-colors";
import { formatMinutes } from "@/lib/whatsapp/format-duration";
import { AutoRefresh, CumulativeChart, MessagesChart, NewChatsChart, StatusDonut, TimeChart } from "@/modules/whatsapp/dashboard-charts";
import { can } from "@/server/context";
import { chatDashboard } from "@/server/services/chat-dashboard.service";
import { requireTenant } from "@/server/session";
import { plural } from "@/lib/format/plural";

export const metadata: Metadata = { title: "Painel do WhatsApp" };
export const dynamic = "force-dynamic";

const PERIODS = [7, 15, 30] as const;
const WEEKDAYS = ["Domingo", "Segunda", "Terça", "Quarta", "Quinta", "Sexta", "Sábado"];
const STATUS = [
  { key: "open", label: "Aberto", color: C.open },
  { key: "inService", label: "Em atendimento", color: C.inService },
  { key: "waiting", label: "Aguardando", color: C.waiting },
  { key: "resolved", label: "Resolvido", color: C.resolved },
  { key: "closed", label: "Fechado", color: C.closed },
  { key: "undefined", label: "Sem status", color: C.undefined },
] as const;

/** Cartão recolhível (como o botão de minimizar do painel). */
function Panel({ title, description, children, testId }: { title: string; description?: string; children: ReactNode; testId?: string }) {
  return (
    <details open className="group rounded-xl border border-border bg-surface shadow-[0_1px_2px_rgba(0,0,0,0.04)]" data-testid={testId}>
      <summary className="flex cursor-pointer list-none items-start justify-between gap-3 border-b border-border px-5 py-4 group-[:not([open])]:border-b-0">
        <div>
          <h2 className="text-[15px] font-semibold tracking-[-0.01em]">{title}</h2>
          {description ? <p className="mt-0.5 text-xs text-muted">{description}</p> : null}
        </div>
        <span className="rounded-md border border-border px-2 py-0.5 text-xs text-muted group-open:hidden">Mostrar</span>
        <span className="hidden rounded-md border border-border px-2 py-0.5 text-xs text-muted group-open:inline">Recolher</span>
      </summary>
      <div className="p-5">{children}</div>
    </details>
  );
}

/** Link para a lista de conversas já filtrada: situação (`s`) + responsável/fila da linha. */
function drillHref(rowKey: string | null, s: string) {
  const p = new URLSearchParams({ s });
  if (rowKey === "none") { p.set("resp", "ninguem"); p.set("fila", "nenhuma"); }
  else if (rowKey?.startsWith("q:")) { p.set("resp", "ninguem"); p.set("fila", rowKey.slice(2)); }
  else if (rowKey?.startsWith("u:")) p.set("resp", rowKey.slice(2));
  return `/atendimento?${p}`;
}

function Cell({ value, color, href, label }: { value: number; color?: string; href: string; label: string }) {
  if (!value) return <span className="text-muted tabular-nums">0</span>;
  return (
    <Link href={href} aria-label={`Ver ${value} ${plural(value, "conversa", "conversas")}: ${label}`} title="Ver estas conversas" data-testid="dash-cell" className={`inline-block min-w-14 rounded-md border px-3 py-1 text-center tabular-nums transition-colors hover:bg-surface-2 focus-visible:outline-2 focus-visible:outline-primary ${color ? "" : "border-border-strong font-semibold"}`} style={color ? { borderColor: color } : undefined}>
      {value}
    </Link>
  );
}

function Heatmap({ grid, label }: { grid: number[][]; label: string }) {
  const max = Math.max(0, ...grid.flat());
  return (
    <div className="overflow-x-auto">
      <table className="w-full min-w-[720px] border-collapse text-[11px]" aria-label={label}>
        <tbody>
          {grid.map((hours, dow) => (
            <tr key={dow}>
              <th className="w-20 border border-border px-2 py-1.5 text-right font-medium">{WEEKDAYS[dow]}</th>
              {hours.map((v, h) => (
                <td key={h} title={`${WEEKDAYS[dow]}, ${String(h).padStart(2, "0")}h: média de ${v.toString().replace(".", ",")}`} className="h-7 border border-border text-center tabular-nums" style={v && max ? { background: `color-mix(in srgb, ${C.inService} ${Math.round(12 + (v / max) * 78)}%, transparent)`, color: v / max > 0.55 ? "#fff" : undefined } : undefined}>
                  {v ? v.toString().replace(".", ",") : ""}
                </td>
              ))}
            </tr>
          ))}
          <tr>
            <td />
            {Array.from({ length: 24 }, (_, h) => <th key={h} className="border border-border py-1 font-semibold">{String(h).padStart(2, "0")}h</th>)}
          </tr>
        </tbody>
      </table>
    </div>
  );
}

function fmtDate(d: Date | null, tz: string) {
  return d ? d.toLocaleString("pt-BR", { dateStyle: "short", timeStyle: "short", timeZone: tz }) : "—";
}
const avg = (total: number, days: number) => (total / days).toFixed(2).replace(".", ",");

export default async function ChatDashboardPage({ searchParams }: { searchParams: Promise<{ dias?: string }> }) {
  const { ctx } = await requireTenant();
  if (!can(ctx, "whatsapp:manage")) return <AccessDenied />;
  const sp = await searchParams;
  const days = PERIODS.find((p) => String(p) === sp.dias) ?? 7;
  const d = await chatDashboard(ctx, { days });
  const tz = ctx.timezone;

  return (
    <div className="mx-auto max-w-6xl space-y-5 p-4 pb-12" data-testid="chat-dashboard">
      <AutoRefresh seconds={60} />
      <PageHeader
        title="Painel do WhatsApp"
        description={`Visão da operação de atendimento. Atualiza sozinho a cada minuto · ${fmtDate(d.generatedAt, tz)}`}
        actions={
          <div className="flex flex-wrap items-center gap-3 text-sm">
            <nav className="flex overflow-hidden rounded-md border border-border" aria-label="Período">
              {PERIODS.map((p) => (
                <Link key={p} href={`/atendimento/painel?dias=${p}`} className={`px-3 py-1.5 ${p === days ? "bg-primary text-primary-fg" : "hover:bg-surface-2"}`} aria-current={p === days ? "page" : undefined}>{p} dias</Link>
              ))}
            </nav>
            <Link className="underline" href="/atendimento/relatorios">Relatórios</Link>
            <Link className="underline" href="/atendimento">Voltar às conversas</Link>
          </div>
        }
      />

      <Panel title="Conversas em aberto" description="Todas as conversas que ainda não tiveram o atendimento concluído, por responsável. Clique num número para ver e responder essas conversas." testId="dash-unresolved">
        {/* No celular a tabela cortava colunas: cada linha vira um cartão com o total e as três situações. */}
        <ul className="space-y-2 sm:hidden" data-testid="dash-unresolved-cards">
          {[{ key: null, name: "Todas", ...d.unresolved.totals }, ...d.unresolved.rows].map((r) => (
            <li key={r.key ?? "todas"} className="rounded-lg border border-border p-3">
              <div className="flex items-center justify-between gap-2">
                <span className="min-w-0 truncate font-semibold">{r.name}{"kind" in r && r.kind === "USER" ? <span className="block text-xs font-normal text-muted">{r.online ? "Conectado" : "Desconectado"}</span> : null}</span>
                <span className="flex items-center gap-2 text-xs text-muted">Total <Cell value={r.total} href={drillHref(r.key, "pendentes")} label={`não resolvidas · ${r.name}`} /></span>
              </div>
              <div className="mt-2 grid grid-cols-3 gap-2 text-center text-xs text-muted">
                <div>Aberto<div className="mt-1"><Cell value={r.open} color={C.open} href={drillHref(r.key, "OPEN")} label={`abertas · ${r.name}`} /></div></div>
                <div>Em atendimento<div className="mt-1"><Cell value={r.inService} color={C.inService} href={drillHref(r.key, "IN_SERVICE")} label={`em atendimento · ${r.name}`} /></div></div>
                <div>Aguardando<div className="mt-1"><Cell value={r.waiting} color={C.waiting} href={drillHref(r.key, "WAITING")} label={`aguardando · ${r.name}`} /></div></div>
              </div>
            </li>
          ))}
        </ul>
        <div className="hidden overflow-x-auto sm:block">
          <table className="w-full min-w-[640px] text-sm">
            <thead>
              <tr className="border-b border-border text-xs uppercase tracking-wide text-muted">
                <th className="py-2 text-left">Pessoa</th>
                <th className="py-2 text-center"><Link className="hover:text-fg hover:underline" href={drillHref(null, "OPEN")}>Aberto ({d.unresolved.totals.open})</Link></th>
                <th className="py-2 text-center"><Link className="hover:text-fg hover:underline" href={drillHref(null, "IN_SERVICE")}>Em atendimento ({d.unresolved.totals.inService})</Link></th>
                <th className="py-2 text-center"><Link className="hover:text-fg hover:underline" href={drillHref(null, "WAITING")}>Aguardando ({d.unresolved.totals.waiting})</Link></th>
                <th className="py-2 text-center"><Link className="hover:text-fg hover:underline" href={drillHref(null, "pendentes")}>Total ({d.unresolved.totals.total})</Link></th>
              </tr>
            </thead>
            <tbody>
              {d.unresolved.rows.map((r) => (
                <tr key={r.key} className="border-b border-border last:border-0">
                  <td className="py-2">
                    <div className="flex items-center gap-2">
                      {r.kind === "USER" ? <span aria-hidden className={`h-2 w-2 shrink-0 rounded-full ${r.online ? "bg-success" : "bg-border-strong"}`} /> : <span className="w-2" />}
                      <div>
                        <div className={r.kind === "USER" ? "font-medium" : "font-semibold uppercase"} title={r.email ?? undefined}>{r.name}</div>
                        {r.kind === "USER" ? <div className={`text-xs ${r.online ? "text-success" : "text-muted"}`}>{r.online ? "Conectado" : "Desconectado"}</div> : null}
                      </div>
                    </div>
                  </td>
                  <td className="py-2 text-center"><Cell value={r.open} color={C.open} href={drillHref(r.key, "OPEN")} label={`abertas · ${r.name}`} /></td>
                  <td className="py-2 text-center"><Cell value={r.inService} color={C.inService} href={drillHref(r.key, "IN_SERVICE")} label={`em atendimento · ${r.name}`} /></td>
                  <td className="py-2 text-center"><Cell value={r.waiting} color={C.waiting} href={drillHref(r.key, "WAITING")} label={`aguardando · ${r.name}`} /></td>
                  <td className="py-2 text-center"><Cell value={r.total} href={drillHref(r.key, "pendentes")} label={`não resolvidas · ${r.name}`} /></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Panel>

      <Panel title="Situação das conversas" description="Situação atual de todas as conversas do escritório." testId="dash-status">
        <div className="flex flex-col items-center gap-6 md:flex-row md:justify-between">
          <div className="grid w-full grid-cols-2 gap-3 sm:grid-cols-3 md:max-w-xl">
            {STATUS.map((s) => (
              <div key={s.key} className="rounded-lg border border-border border-l-4 p-3" style={{ borderLeftColor: s.color }}>
                {/* o nome vai na cor do texto (a cor da barra não dá contraste em 12 px); a cor fica na bolinha */}
                <div className="flex items-center gap-1.5 text-xs font-semibold uppercase"><span aria-hidden className="h-2 w-2 shrink-0 rounded-full" style={{ background: s.color }} />{s.label}</div>
                <div className="text-2xl font-semibold tabular-nums">{d.status[s.key]}</div>
              </div>
            ))}
          </div>
          <StatusDonut data={STATUS.map((s) => ({ label: s.label, value: d.status[s.key], color: s.color }))} />
        </div>
      </Panel>

      <Panel title={`Conversas novas — últimos ${days} dias`} description="Conversas novas = contatos que conversaram pela primeira vez. Atendimentos = mensagens recebidas que abriram ou reabriram uma conversa (após o intervalo de reabertura do número)." testId="dash-new">
        <div className="grid gap-6 md:grid-cols-[180px_1fr]">
          <div className="space-y-4 text-sm">
            <div><div className="font-semibold" style={{ color: C.inService }}>Conversas: <span className="text-fg">{d.totals.newChats}</span></div><div className="text-muted">Média/dia: {avg(d.totals.newChats, days)}</div></div>
            <div className="border-t border-border pt-4"><div className="font-semibold" style={{ color: C.open }}>Atendimentos: <span className="text-fg">{d.totals.attendances}</span></div><div className="text-muted">Média/dia: {avg(d.totals.attendances, days)}</div></div>
          </div>
          <NewChatsChart data={d.series} />
        </div>
      </Panel>

      <Panel title="Conversas — acumulado" description="Total de conversas existentes ao fim de cada dia." testId="dash-cumulative">
        <CumulativeChart data={d.series} />
      </Panel>

      <Panel title={`Mensagens — últimos ${days} dias`} description="Não conta notas internas nem mensagens importadas do histórico." testId="dash-messages">
        <div className="grid gap-6 md:grid-cols-[180px_1fr]">
          <div className="space-y-4 text-sm">
            <div><div>Enviadas: <span className="font-semibold" style={{ color: C.resolved }}>{d.totals.sent}</span></div><div className="text-muted">Média/dia: {Math.round(d.totals.sent / days)}</div></div>
            <div className="border-t border-border pt-4"><div>Recebidas: <span className="font-semibold" style={{ color: C.inService }}>{d.totals.received}</span></div><div className="text-muted">Média/dia: {Math.round(d.totals.received / days)}</div></div>
          </div>
          <MessagesChart data={d.series} />
        </div>
      </Panel>

      <Panel title="Conversas por horário" description="Média por dia da semana nos últimos 30 dias. Quanto mais escura a célula, maior o movimento." testId="dash-heatmap">
        <div className="space-y-6">
          <div><h3 className="mb-2 text-sm font-medium">Dias e horários em que as conversas são criadas</h3><Heatmap grid={d.heatmaps.created} label="Conversas criadas por dia da semana e hora" /></div>
          <div><h3 className="mb-2 text-sm font-medium">Dias e horários em que os atendimentos começam (conversa passa a &quot;Aberto&quot;)</h3><Heatmap grid={d.heatmaps.started} label="Atendimentos iniciados por dia da semana e hora" /></div>
        </div>
      </Panel>

      <Panel title={`Tempo de atendimento — últimos ${days} dias`} description="Tempo médio que a conversa fica em cada situação, pelo dia em que saiu dela. O histórico de situações começa a ser gravado a partir da instalação deste painel." testId="dash-times">
        <div className="grid gap-6 md:grid-cols-2">
          {([
            { key: "open", label: "Tempo médio em Aberto", color: C.open },
            { key: "inService", label: "Tempo médio Em atendimento", color: C.inService },
            { key: "waiting", label: "Tempo médio em Aguardando", color: C.waiting },
            { key: "resolve", label: "Tempo médio para ficar Resolvido ou Fechado", color: C.resolved },
          ] as const).map((t) => (
            <div key={t.key}>
              <p className="text-sm">{t.label}: <span className="font-semibold">{formatMinutes(d.timeAverages[t.key])}</span></p>
              {d.timeSeries.some((s) => s[t.key] !== null)
                ? <TimeChart label={t.label} color={t.color} data={d.timeSeries.map((s) => ({ label: s.label, value: s[t.key] }))} />
                : <p className="mt-3 flex h-32 items-center justify-center rounded-lg border border-dashed border-border text-xs text-muted">Ainda sem mudanças de situação concluídas no período.</p>}
            </div>
          ))}
        </div>
      </Panel>

      <Panel title="Usuários" description="Pessoas com acesso ao WhatsApp. Conectado = usou o sistema nos últimos 10 minutos." testId="dash-users">
        <div className="overflow-x-auto">
          <table className="w-full min-w-[560px] text-sm">
            <thead>
              <tr className="border-b border-border text-left text-xs uppercase tracking-wide text-muted">
                <th className="py-2">Nome</th><th className="py-2">Status</th><th className="py-2">Último login</th><th className="py-2">Visto pela última vez</th>
              </tr>
            </thead>
            <tbody>
              {d.users.map((u) => (
                <tr key={u.id} className="border-b border-border last:border-0">
                  <td className="py-2"><div className="font-medium text-primary-text" title={u.email ?? undefined}>{u.name}</div></td>
                  <td className="py-2"><span className={`rounded-md border px-2.5 py-0.5 text-xs ${u.online ? "border-success/60 text-success" : "border-danger/40 text-muted"}`}>{u.online ? "CONECTADO" : "DESCONECTADO"}</span></td>
                  <td className="py-2 tabular-nums">{fmtDate(u.lastLoginAt, tz)}</td>
                  <td className="py-2 tabular-nums">{fmtDate(u.lastSeenAt, tz)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Panel>
    </div>
  );
}
