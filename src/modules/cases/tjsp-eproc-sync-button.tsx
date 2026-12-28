"use client";
import { useCallback, useEffect, useState } from "react";
import { Alert } from "@/components/ui/alert";
import { plural } from "@/lib/format/plural";

type BoxJob = {
  id: string;
  label?: string;
  status: string;
  message: string | null;
  progress: { events?: number; documents?: number; transferredDocuments?: number; failedDocuments?: number } | null;
  createdAt: string;
};

const BUSY = new Set(["QUEUED", "RUNNING"]);

/** Consulta ao eproc do processo: o botão "Atualizar do tribunal" a dispara junto com o DataJud. */
export function useTjspEprocSync(caseId: string, enabled: boolean) {
  const [job, setJob] = useState<BoxJob | null>(null);
  const [error, setError] = useState<string>();
  const [loading, setLoading] = useState(false);

  const refresh = useCallback(async () => {
    const response = await fetch(`/api/box/jobs?caseId=${encodeURIComponent(caseId)}`, { cache: "no-store" });
    const body = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(body.error ?? "Não foi possível consultar o estado da sincronização.");
    setJob(body.job ?? null);
  }, [caseId]);

  useEffect(() => {
    if (!enabled) return;
    let cancelled = false;
    async function loadLatest() {
      try {
        const response = await fetch(`/api/box/jobs?caseId=${encodeURIComponent(caseId)}`, { cache: "no-store" });
        const body = await response.json().catch(() => ({}));
        if (!response.ok) throw new Error(body.error ?? "Não foi possível consultar o estado da sincronização.");
        if (!cancelled) setJob(body.job ?? null);
      } catch (e) {
        if (!cancelled) setError(e instanceof Error ? e.message : "Não foi possível consultar o estado da sincronização.");
      }
    }
    void loadLatest();
    return () => { cancelled = true; };
  }, [caseId, enabled]);
  useEffect(() => {
    if (!job || !BUSY.has(job.status)) return;
    const timer = setInterval(() => { void refresh().catch((e) => setError(e.message)); }, 3_000);
    return () => clearInterval(timer);
  }, [job, refresh]);

  async function startSync() {
    setError(undefined);
    setLoading(true);
    try {
      const response = await fetch("/api/box/jobs", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ caseId, requestKey: crypto.randomUUID() }),
      });
      const body = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(body.error ?? "Não foi possível criar o job.");
      await refresh();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Não foi possível iniciar a consulta.");
    } finally {
      setLoading(false);
    }
  }

  const running = Boolean(job && BUSY.has(job.status));
  return { startSync, loading, busy: loading || running, running, error, job };
}

export function TjspEprocSyncStatus({ job, error, timeZone }: { job: BoxJob | null; error?: string; timeZone: string }) {
  return (
    <>
      {error ? <Alert tone="error">{error}</Alert> : null}
      {job ? <p className="text-xs text-muted" aria-live="polite">
        {job.label ?? "eproc"} ({new Date(job.createdAt).toLocaleString("pt-BR", { timeZone, dateStyle: "short", timeStyle: "short" })}): {job.message ?? `Job ${job.status.toLowerCase()}`}
        {job.progress?.events !== undefined ? ` · ${job.progress.events} ${plural(job.progress.events, "evento", "eventos")}` : ""}
        {job.progress?.documents !== undefined ? ` · ${job.progress.transferredDocuments ?? 0}/${job.progress.documents} ${plural(job.progress.documents, "documento", "documentos")} enviados` : ""}
      </p> : null}
    </>
  );
}
