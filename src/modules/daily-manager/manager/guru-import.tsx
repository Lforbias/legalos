"use client";
import { useState } from "react";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import type { guruAssignees } from "@/server/services/guru-assignees.service";

type Report = Awaited<ReturnType<typeof guruAssignees>>;

export function GuruAssigneesImport() {
  const router = useRouter();
  const [file, setFile] = useState<File | null>(null);
  const [map, setMap] = useState<Record<string, string>>({});
  const [report, setReport] = useState<Report | null>(null);
  const [done, setDone] = useState<number | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  async function send(apply: boolean, names = map) {
    if (!file) return;
    setBusy(true);
    setError("");
    setDone(null);
    try {
      const body = new FormData();
      body.set("arquivo", file);
      body.set("nomes", JSON.stringify(names));
      body.set("modo", apply ? "importar" : "simular");
      const res = await fetch("/api/whatsapp/assignees-import", { method: "POST", body });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? "Não foi possível ler o arquivo.");
      if (apply) { setDone(data.applied); setReport(null); router.refresh(); } else setReport(data as Report);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Não foi possível enviar o arquivo.");
    } finally {
      setBusy(false);
    }
  }

  const skipped = report?.skipped;
  return (
    <Card className="p-4">
      <details>
        <summary className="cursor-pointer font-semibold">Definir responsáveis pelo relatório do ChatGuru</summary>
        <div className="mt-3 space-y-3 text-sm">
          <p className="text-muted">Envie o relatório “Mensagens”. Fica responsável quem mais respondeu o contato nos últimos 30 dias de atendimento. Quem já tem responsável não muda, e nada é enviado ao cliente.</p>
          <input type="file" accept=".csv,text/csv" aria-label="Relatório do ChatGuru" onChange={(e) => { setFile(e.target.files?.[0] ?? null); setMap({}); setReport(null); setDone(null); setError(""); }} />
          <Button type="button" variant="secondary" disabled={!file || busy} onClick={() => send(false)}>{busy ? "Lendo…" : "Ver prévia"}</Button>
          {error && <p role="alert" className="text-danger">{error}</p>}
          {done !== null && <p role="status" className="font-medium">{done} conversa(s) receberam responsável.</p>}
          {report && skipped && (
            <>
              <fieldset className="space-y-2">
                <legend className="font-medium">Quem é quem</legend>
                {report.authors.map((a) => (
                  <label key={a.author} className="flex flex-wrap items-center justify-between gap-2">
                    <span>{a.author} <span className="text-muted">({a.count} mensagens)</span></span>
                    <select className="rounded-md border bg-surface px-2 py-1" value={a.userId} disabled={busy} onChange={(e) => { const next = { ...map, [a.author]: e.target.value }; setMap(next); void send(false, next); }}>
                      <option value="">Não usar</option>
                      {report.members.map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}
                    </select>
                  </label>
                ))}
              </fieldset>
              <p className="font-medium">{report.rows.length} conversa(s) vão receber responsável.</p>
              <p className="text-muted">
                Ficam como estão: {skipped.alreadyAssigned} já com responsável, {skipped.noTeamReply} sem resposta da equipe, {skipped.noPerson} atendidas só por nomes não usados, {skipped.noAccess} sem acesso da pessoa. {skipped.notInLegalos} contato(s) do arquivo não têm conversa no LegalOS.
              </p>
              {report.rows.length > 0 && (
                <>
                  <ul className="max-h-80 divide-y overflow-y-auto rounded-md border">
                    {report.rows.map((r) => (
                      <li key={r.conversationId} className="flex flex-wrap justify-between gap-2 px-3 py-1.5">
                        <span>{r.name} <span className="text-muted">{r.phone}</span></span>
                        <span>{r.person}{r.split && <span className="text-muted"> · dividido, conferir</span>}</span>
                      </li>
                    ))}
                  </ul>
                  <Button type="button" disabled={busy} onClick={() => send(true)}>{busy ? "Gravando…" : `Definir ${report.rows.length} responsável(is)`}</Button>
                </>
              )}
            </>
          )}
        </div>
      </details>
    </Card>
  );
}
