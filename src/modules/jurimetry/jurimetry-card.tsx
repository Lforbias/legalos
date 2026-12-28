"use client";

import * as React from "react";
import { BarChart3, ExternalLink } from "lucide-react";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Card, CardBody, CardHeader } from "@/components/ui/card";
import { Input } from "@/components/ui/form";
import type { JurimetryResult } from "@/server/services/jurimetry.service";
import { courtJurimetryAction } from "./actions";
import { plural } from "@/lib/format/plural";

const TONE: Record<string, string> = { procedente: "bg-success", parcial: "bg-info", improcedente: "bg-danger", extinto: "bg-muted", acordo: "bg-warning" };
const br = (ymd: string | null) => (ymd ? ymd.split("-").reverse().join("/") : "—");

/** Como este juízo decide: sentenças recentes da vara no DJEN sobre o tema do processo. */
export function JurimetryCard({ caseId, defaultTheme, unit }: { caseId: string; defaultTheme: string; unit: string | null }) {
  const [theme, setTheme] = React.useState(defaultTheme);
  const [r, setR] = React.useState<JurimetryResult | null>(null);
  const [err, setErr] = React.useState<string | null>(null);
  const [pending, start] = React.useTransition();
  const run = (refresh = false) => start(async () => {
    setErr(null);
    const res = await courtJurimetryAction(caseId, theme, refresh);
    if (!res.ok) { setErr(res.message ?? "Não foi possível consultar o DJEN agora."); return; }
    setR(res.data!);
  });
  const total = r ? r.counts.reduce((n, c) => n + c.n, 0) : 0;
  return (
    <Card data-testid="jurimetry">
      <CardHeader title="Como este juízo decide" description={`Sentenças publicadas no DJEN ${unit ? `por “${unit}”` : "neste tribunal"} sobre o tema, nos últimos 6 meses.`} />
      <CardBody className="space-y-3 text-sm">
        <form className="flex gap-2" onSubmit={(e) => { e.preventDefault(); run(); }}>
          <Input value={theme} onChange={(e) => setTheme(e.target.value)} placeholder="Tema (ex.: horas extras)" aria-label="Tema" />
          <Button size="sm" type="submit" loading={pending}><BarChart3 className="h-4 w-4" aria-hidden />Ver</Button>
        </form>
        {pending ? <p className="text-xs text-muted">Pesquisando no DJEN… pode levar até um minuto.</p> : null}
        {err ? <Alert tone="error">{err}</Alert> : null}
        {r ? (
          <div className="space-y-3">
            {total ? (
              <>
                {r.favorableRate !== null ? <p><span className="text-2xl font-semibold">{Math.round(r.favorableRate * 100)}%</span> <span className="text-muted">favorável ao lado do nosso cliente ({total} sentenças)</span></p> : <p className="text-muted">{total} {plural(total, "sentença encontrada", "sentenças encontradas")}: poucas para tirar percentual.</p>}
                <div className="flex h-2 overflow-hidden rounded-full bg-surface-2" aria-hidden>{r.counts.map((c) => <div key={c.outcome} className={TONE[c.outcome]} style={{ width: `${(c.n / total) * 100}%` }} />)}</div>
                <ul className="flex flex-wrap gap-x-3 gap-y-1 text-xs">{r.counts.map((c) => <li key={c.outcome} className="flex items-center gap-1"><span className={`inline-block h-2 w-2 rounded-full ${TONE[c.outcome]}`} />{c.label}: {c.n}</li>)}</ul>
                <details>
                  <summary className="cursor-pointer text-xs text-primary-text">Ver as decisões ({r.recent.length})</summary>
                  <ul className="mt-2 space-y-2 text-xs">
                    {r.recent.map((d, i) => (
                      <li key={i} className="rounded border border-border p-2">
                        <p className="font-medium">{d.label} · {br(d.date)}{d.link ? <a className="ml-1 inline-flex items-center gap-0.5 text-primary-text hover:underline" href={d.link} target="_blank" rel="noreferrer">oficial<ExternalLink className="h-3 w-3" aria-hidden /></a> : null}</p>
                        <p className="text-muted">{d.orgao ?? ""}{d.process ? ` · ${d.process}` : ""}</p>
                        <p className="mt-1">…{d.excerpt}…</p>
                      </li>
                    ))}
                  </ul>
                </details>
              </>
            ) : <p className="text-muted">Nenhuma sentença com esse tema encontrada{unit ? " nesta vara" : ""}. Tente um tema mais curto.</p>}
            <p className="text-xs text-muted">{r.note} Consulta de {new Date(r.cachedAt).toLocaleDateString("pt-BR")}. <button type="button" className="underline" onClick={() => run(true)}>Atualizar</button></p>
          </div>
        ) : null}
      </CardBody>
    </Card>
  );
}
