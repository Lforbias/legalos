"use client";

import * as React from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Check, ChevronDown, ChevronUp, FileText, MoreVertical, Printer, RotateCcw, Trash2 } from "lucide-react";
import { Alert } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { PublicNoticeLink } from "./public-notice-link";
import { concludeCentralAction, discardCentralAction, reopenCentralAction } from "./central-actions";
import { plural } from "@/lib/format/plural";

export type CentralRow = {
  id: string;
  title: string;
  kindLabel: string;
  status: string;
  court: string | null;
  courtCode: string | null;
  caseNumber: string | null;
  sourceLabel: string;
  tipo: "diario" | "intimacao";
  divulgadoEm: string | null;
  publicadoEm: string | null;
  capturadoEm: string | null;
  nomePesquisado: string | null;
  discardReason: string | null;
  excerpt: string;
  content: string;
  case: { id: string; title: string; number: string | null; responsible: string | null; client: string | null } | null;
};

const br = (ymd: string | null) => (ymd ? `${ymd.slice(8, 10)}/${ymd.slice(5, 7)}/${ymd.slice(0, 4)}` : "—");
const STATUS: Record<string, { label: string; tone: "warning" | "success" | "neutral" }> = {
  NEW: { label: "Não tratada", tone: "warning" },
  DISTRIBUTED: { label: "Não tratada", tone: "warning" },
  PROCESSED: { label: "Tratada", tone: "success" },
  DISCARDED: { label: "Descartada", tone: "neutral" },
};
const isOpen = (s: string) => s !== "PROCESSED" && s !== "DISCARDED";

export function CentralList({ rows, canWrite, cases }: { rows: CentralRow[]; canWrite: boolean; cases: { id: string; title: string; number: string | null }[] }) {
  const router = useRouter();
  const [selected, setSelected] = React.useState<Set<string>>(new Set());
  const [expanded, setExpanded] = React.useState<Set<string>>(new Set());
  const [menu, setMenu] = React.useState<string | null>(null);
  const [discarding, setDiscarding] = React.useState<string[] | null>(null);
  const [reason, setReason] = React.useState("");
  const [message, setMessage] = React.useState<{ tone: "success" | "error"; text: string } | null>(null);
  const [pending, start] = React.useTransition();

  const openIds = rows.filter((r) => isOpen(r.status)).map((r) => r.id);
  const allSelected = openIds.length > 0 && openIds.every((id) => selected.has(id));
  const toggle = (set: Set<string>, id: string) => { const n = new Set(set); if (n.has(id)) n.delete(id); else n.add(id); return n; };

  const run = (fn: () => Promise<{ ok: boolean; message?: string; data?: number }>, done: (n: number) => string) => start(async () => {
    const r = await fn();
    if (!r.ok) setMessage({ tone: "error", text: r.message ?? "Não foi possível concluir a ação." });
    else { setMessage({ tone: "success", text: done(r.data ?? 0) }); setSelected(new Set()); setMenu(null); setDiscarding(null); setReason(""); router.refresh(); }
  });
  const conclude = (ids: string[]) => run(() => concludeCentralAction(ids), (n) => `${n} ${plural(n, "publicação marcada", "publicações marcadas")} como tratada(s).`);
  const discard = (ids: string[]) => run(() => discardCentralAction(ids, reason || undefined), (n) => `${n} ${plural(n, "publicação descartada", "publicações descartadas")}.`);

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          {canWrite && openIds.length ? (
            <label className="inline-flex items-center gap-2 text-sm">
              <input type="checkbox" checked={allSelected} onChange={() => setSelected(allSelected ? new Set() : new Set(openIds))} aria-label="Selecionar todas as não tratadas desta página" />
              Selecionar todas
            </label>
          ) : null}
          {selected.size ? (
            <>
              <span className="text-sm text-muted">{selected.size} {plural(selected.size, "selecionada", "selecionadas")}</span>
              <Button size="sm" variant="secondary" disabled={pending} onClick={() => conclude([...selected])}><Check className="h-4 w-4" aria-hidden />Concluir</Button>
              <Button size="sm" variant="danger" disabled={pending} onClick={() => setDiscarding([...selected])}><Trash2 className="h-4 w-4" aria-hidden />Descartar</Button>
            </>
          ) : null}
        </div>
        <button type="button" className="text-sm font-medium text-primary-text hover:underline" onClick={() => setExpanded(expanded.size === rows.length ? new Set() : new Set(rows.map((r) => r.id)))}>
          {expanded.size === rows.length ? "Recolher todos" : "Expandir todos"}
        </button>
      </div>

      {message ? <Alert tone={message.tone}>{message.text}</Alert> : null}

      {discarding ? (
        <div className="rounded-lg border border-danger/40 bg-danger-bg/40 p-3">
          <p className="text-sm font-medium">Descartar {discarding.length} {plural(discarding.length, "publicação", "publicações")}?</p>
          <p className="mt-1 text-xs text-muted">Ela sai da lista de não tratadas e fica em “Descartadas”. Dá para reabrir depois.</p>
          <label className="mt-2 block text-xs text-muted" htmlFor="central-discard-reason">Motivo (opcional)</label>
          <input id="central-discard-reason" value={reason} onChange={(e) => setReason(e.target.value)} maxLength={300} placeholder="Ex.: publicação de outro advogado homônimo" className="mt-1 w-full rounded-lg border border-border bg-surface px-3 py-2 text-sm" />
          <div className="mt-2 flex gap-2">
            <Button size="sm" variant="danger" disabled={pending} loading={pending} onClick={() => discard(discarding)}>Descartar</Button>
            <Button size="sm" variant="ghost" disabled={pending} onClick={() => { setDiscarding(null); setReason(""); }}>Cancelar</Button>
          </div>
        </div>
      ) : null}

      <div className="overflow-x-auto rounded-lg border border-border">
        <table className="w-full min-w-[920px] text-sm">
          <thead className="bg-surface-2 text-left text-xs uppercase tracking-wide text-muted">
            <tr>
              <th className="w-8 px-3 py-2"><span className="sr-only">Selecionar</span></th>
              <th className="px-3 py-2">Divulgado em</th>
              <th className="px-3 py-2">Tipo</th>
              <th className="px-3 py-2">Processo</th>
              <th className="px-3 py-2">Diário / órgão</th>
              <th className="px-3 py-2">Nome pesquisado</th>
              <th className="px-3 py-2">Status</th>
              <th className="px-3 py-2 text-right">Ações</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => {
              const st = STATUS[r.status] ?? { label: r.status, tone: "neutral" as const };
              const open = isOpen(r.status);
              const isExpanded = expanded.has(r.id);
              return (
                <React.Fragment key={r.id}>
                  <tr className="border-t border-border align-top">
                    <td className="px-3 pt-3">
                      {canWrite && open ? <input type="checkbox" checked={selected.has(r.id)} onChange={() => setSelected(toggle(selected, r.id))} aria-label={`Selecionar ${r.title}`} /> : null}
                    </td>
                    <td className="whitespace-nowrap px-3 pt-3">
                      <p>{br(r.divulgadoEm)}</p>
                      {r.publicadoEm ? <p className="text-xs text-muted">Publicado em {br(r.publicadoEm)}</p> : null}
                      <p className="text-xs text-muted">Capturado {br(r.capturadoEm)}</p>
                    </td>
                    <td className="px-3 pt-3">
                      <span className="inline-flex items-center gap-1" title={r.tipo === "intimacao" ? "Intimação eletrônica (painel do tribunal)" : "Diário oficial"}>
                        <FileText className="h-4 w-4 text-muted" aria-hidden />
                        <span className="text-xs">{r.tipo === "intimacao" ? "Intimação" : "Diário"}</span>
                      </span>
                      <p className="mt-1 text-xs text-muted">{r.kindLabel}</p>
                      <Link href={`/escritorio/juridico/publicacoes/${r.id}`} className="mt-1 inline-block text-xs font-medium text-primary-text hover:underline">Abrir e tratar</Link>
                    </td>
                    <td className="px-3 pt-3">
                      <p className="font-medium">{r.caseNumber ?? r.case?.number ?? "Sem número"}</p>
                      {r.case ? (
                        <>
                          <Link href={`/processos/${r.case.id}?aba=publicacoes`} className="text-primary-text hover:underline">{r.case.client ?? r.case.title}</Link>
                          {r.case.responsible ? <p className="text-xs text-muted">Responsável: {r.case.responsible}</p> : null}
                        </>
                      ) : <p className="text-xs text-warning">Sem processo vinculado</p>}
                    </td>
                    <td className="px-3 pt-3">
                      <p className="font-medium">{r.sourceLabel}</p>
                      {r.court ? <p className="text-xs text-muted">{r.court}</p> : null}
                    </td>
                    <td className="px-3 pt-3 text-xs">{r.nomePesquisado ?? "—"}</td>
                    <td className="px-3 pt-3">
                      <Badge tone={st.tone}>{st.label}</Badge>
                      {r.discardReason ? <p className="mt-1 max-w-40 text-xs text-muted">{r.discardReason}</p> : null}
                    </td>
                    <td className="relative px-3 pt-3 text-right">
                      <div className="inline-flex items-center gap-1">
                        {canWrite && open ? <Button size="sm" variant="ghost" title="Concluir (tratada)" aria-label={`Concluir ${r.title}`} disabled={pending} onClick={() => conclude([r.id])}><Check className="h-4 w-4" aria-hidden /></Button> : null}
                        {canWrite ? (
                          <Button size="sm" variant="ghost" aria-label="Mais ações" aria-expanded={menu === r.id} onClick={() => setMenu(menu === r.id ? null : r.id)}><MoreVertical className="h-4 w-4" aria-hidden /></Button>
                        ) : null}
                      </div>
                      {menu === r.id ? (
                        <div role="menu" className="absolute right-3 z-10 mt-1 w-48 rounded-lg border border-border bg-surface p-1 text-left shadow-lg">
                          {open ? <button role="menuitem" type="button" className="flex w-full items-center gap-2 rounded px-2 py-1.5 text-sm hover:bg-surface-2" onClick={() => { setMenu(null); setDiscarding([r.id]); }}><Trash2 className="h-4 w-4" aria-hidden />Descartar</button> : (
                            <button role="menuitem" type="button" className="flex w-full items-center gap-2 rounded px-2 py-1.5 text-sm hover:bg-surface-2" onClick={() => run(() => reopenCentralAction(r.id).then((x) => ({ ...x, data: 1 })), () => "Publicação reaberta.")}><RotateCcw className="h-4 w-4" aria-hidden />Reabrir</button>
                          )}
                        </div>
                      ) : null}
                    </td>
                  </tr>
                  <tr>
                    <td />
                    <td colSpan={7} className="px-3 pb-3 pt-1">
                      <p className={`text-sm text-muted ${isExpanded ? "whitespace-pre-wrap" : "line-clamp-2"}`}>{isExpanded ? r.content : r.excerpt}</p>
                      <button type="button" className="mt-1 inline-flex items-center gap-1 text-xs font-medium text-primary-text hover:underline" onClick={() => setExpanded(toggle(expanded, r.id))}>
                        {isExpanded ? <><ChevronUp className="h-3 w-3" aria-hidden />Recolher</> : <><ChevronDown className="h-3 w-3" aria-hidden />Ler mais</>}
                      </button>
                      {canWrite && open && !r.case ? <div className="mt-2"><PublicNoticeLink noticeId={r.id} cases={cases} /></div> : null}
                    </td>
                  </tr>
                </React.Fragment>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
}

export function PrintButton() {
  return (
    <button type="button" onClick={() => window.print()} className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-border px-3 text-sm hover:bg-surface-2">
      <Printer className="h-4 w-4" aria-hidden />Imprimir
    </button>
  );
}
