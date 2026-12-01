"use client";
import { useCallback, useEffect, useState } from "react";
import { RefreshCw } from "lucide-react";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";

type BoxJob = {
  id: string;
  status: string;
  message: string | null;
  progress: { events?: number; documents?: number; transferredDocuments?: number; failedDocuments?: number } | null;
  createdAt: string;
};

const BUSY = new Set(["QUEUED", "RUNNING"]);

export function TjspEprocSyncButton({ caseId }: { caseId: string }) {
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
  }, [caseId]);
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

  const busy = loading || Boolean(job && BUSY.has(job.status));
  return (
    <div className="flex flex-col items-start gap-2">
      <Button variant="secondary" size="sm" onClick={startSync} disabled={busy} loading={loading}>
        <RefreshCw className="h-4 w-4" aria-hidden />
        {job && BUSY.has(job.status) ? "Consultando TJSP/eproc…" : "Sincronizar TJSP/eproc"}
      </Button>
      {error ? <Alert tone="error">{error}</Alert> : null}
      {job ? <p className="max-w-md text-xs text-muted" aria-live="polite">
        {job.message ?? `Job ${job.status.toLowerCase()}`}
        {job.progress?.events !== undefined ? ` · ${job.progress.events} evento(s)` : ""}
        {job.progress?.documents !== undefined ? ` · ${job.progress.transferredDocuments ?? 0}/${job.progress.documents} documento(s) enviados` : ""}
      </p> : null}
    </div>
  );
}
