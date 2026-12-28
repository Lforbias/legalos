"use client";

import * as React from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { GitBranch, MoreHorizontal, NotebookPen, Pencil, Power, Rss, XCircle } from "lucide-react";
import { Button } from "@/components/ui/button";
import { changeCaseStatusAction } from "./actions";
import { StatusControl } from "./case-panels";
import { AcervoButton } from "./extras-ui";
import { setCourtMonitoringAction } from "./monitoring-actions";
import { safeAction } from "@/lib/safe-action";

/** Menu "Ações" do processo: ações extras (`children`), situação e acervo (único lugar), histórico manual, desdobramento, vincular/desvincular do tribunal, encerrar, editar. */
export function CaseCourtMenu({ caseId, monitoring, status, inAcervo, canWrite, children }: { caseId: string; monitoring: boolean; status: string; inAcervo: boolean; canWrite: boolean; children?: React.ReactNode }) {
  const closed = status === "CLOSED";
  const router = useRouter();
  const [open, setOpen] = React.useState(false);
  const [confirm, setConfirm] = React.useState<null | "unlink" | "close">(null);
  const [error, setError] = React.useState<string | null>(null);
  const [pending, start] = React.useTransition();
  const ref = React.useRef<HTMLDivElement>(null);
  React.useEffect(() => {
    if (!open) return;
    const onDoc = (e: MouseEvent) => { if (!ref.current?.contains(e.target as Node)) { setOpen(false); setConfirm(null); } };
    document.addEventListener("mousedown", onDoc);
    return () => document.removeEventListener("mousedown", onDoc);
  }, [open]);
  if (!canWrite && !React.Children.toArray(children).length) return null;
  const act = (fn: () => Promise<{ ok: boolean; message?: string }>) => start(async () => {
    setError(null);
    const r = await safeAction(fn);
    if (!r.ok) setError(r.message ?? "Não foi possível concluir.");
    else { setOpen(false); setConfirm(null); router.refresh(); }
  });
  const item = "flex w-full items-center gap-2 rounded-md px-2.5 py-2 text-left text-sm hover:bg-surface-2";
  return (
    <div ref={ref} className="relative">
      <Button variant="secondary" aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen((v) => !v)}><MoreHorizontal className="h-4 w-4" aria-hidden />Ações</Button>
      {/* sempre montado: os botões de consulta guardam o andamento mesmo com o menu fechado */}
      <div role="menu" className={`absolute left-0 z-20 mt-1 max-h-[70vh] w-72 max-w-[calc(100vw-2rem)] overflow-y-auto rounded-lg border border-border bg-surface p-1 shadow-lg sm:left-auto sm:right-0 ${open ? "" : "hidden"}`}>
        {React.Children.toArray(children).length ? <div className="flex flex-col items-stretch gap-1 border-b border-border p-1">{children}</div> : null}
        {open && canWrite ? <>
          <div className="space-y-2 border-b border-border px-2.5 py-2">
            <div className="flex items-center justify-between gap-2 text-sm"><span aria-hidden>Situação</span><StatusControl caseId={caseId} status={status} canWrite={canWrite} /></div>
            <p className="text-xs text-muted">Cada alteração é registrada na linha do tempo e na auditoria.</p>
            <AcervoButton caseId={caseId} inAcervo={inAcervo} />
          </div>
          <Link role="menuitem" className={item} href={`/processos/${caseId}?aba=historico&nota=1#nova-anotacao`} onClick={() => setOpen(false)}><NotebookPen className="h-4 w-4" aria-hidden />Adicionar histórico manual</Link>
          <Link role="menuitem" className={item} href={`/processos/${caseId}?aba=recursos`} onClick={() => setOpen(false)}><GitBranch className="h-4 w-4" aria-hidden />Criar desdobramento (recurso ou apenso)</Link>
          {monitoring ? (
            confirm === "unlink" ? (
              <div className="rounded-md bg-warning-bg p-2.5 text-sm">
                <p>Os robôs deixam de buscar andamentos deste processo. As intimações e publicações continuam chegando.</p>
                <div className="mt-2 flex gap-2"><Button size="sm" loading={pending} onClick={() => act(() => setCourtMonitoringAction(caseId, false))}>Desvincular</Button><Button size="sm" variant="ghost" onClick={() => setConfirm(null)}>Cancelar</Button></div>
              </div>
            ) : <button role="menuitem" type="button" className={item} onClick={() => setConfirm("unlink")}><Power className="h-4 w-4" aria-hidden />Desvincular do tribunal</button>
          ) : (
            <button role="menuitem" type="button" className={item} disabled={pending} onClick={() => act(() => setCourtMonitoringAction(caseId, true))}><Rss className="h-4 w-4" aria-hidden />Vincular ao tribunal</button>
          )}
          {!closed ? (
            confirm === "close" ? (
              <div className="rounded-md bg-surface-2 p-2.5 text-sm">
                <p>Encerrar o processo? Ele continua consultável e pode ser reaberto pela situação.</p>
                <div className="mt-2 flex gap-2"><Button size="sm" variant="danger" loading={pending} onClick={() => act(() => changeCaseStatusAction(caseId, "CLOSED"))}>Encerrar</Button><Button size="sm" variant="ghost" onClick={() => setConfirm(null)}>Cancelar</Button></div>
              </div>
            ) : <button role="menuitem" type="button" className={item} onClick={() => setConfirm("close")}><XCircle className="h-4 w-4" aria-hidden />Encerrar processo</button>
          ) : null}
          <Link role="menuitem" className={item} href={`/processos/${caseId}/editar`} onClick={() => setOpen(false)}><Pencil className="h-4 w-4" aria-hidden />Editar dados</Link>
          {error ? <p role="alert" className="px-2.5 py-1 text-xs text-danger">{error}</p> : null}
        </> : null}
      </div>
    </div>
  );
}

/** Ícone "vinculado ao tribunal" (lista e cabeçalho). */
export function CourtLinkBadge({ monitoring }: { monitoring: boolean }) {
  return monitoring
    ? <span title="Vinculado ao tribunal: andamentos buscados automaticamente" className="inline-flex items-center gap-1 text-xs text-success"><Rss className="h-3.5 w-3.5" aria-hidden />Acompanhando</span>
    : <span title="Desvinculado do tribunal: andamentos não são buscados" className="inline-flex items-center gap-1 text-xs text-muted"><Rss className="h-3.5 w-3.5" aria-hidden />Sem acompanhar</span>;
}
