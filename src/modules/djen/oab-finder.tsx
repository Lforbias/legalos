"use client";

import Link from "next/link";
import * as React from "react";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Card, CardBody } from "@/components/ui/card";
import { Field, Input, Select } from "@/components/ui/form";
import { formatYmd } from "@/lib/dates/ymd";
import { plural } from "@/lib/format/plural";
import type { importFromOab, previewByOab } from "@/server/services/oab-preview.service";
import { importFromOabAction, previewByOabAction } from "./oab-actions";

type Preview = Awaited<ReturnType<typeof previewByOab>>;
type Done = Awaited<ReturnType<typeof importFromOab>>;
const MAX_SELECT = 200;

export function OabFinder({ ufs, initialNumber, initialUf }: { ufs: string[]; initialNumber: string; initialUf: string }) {
  const [number, setNumber] = React.useState(initialNumber);
  const [uf, setUf] = React.useState(initialUf);
  const [preview, setPreview] = React.useState<Preview | null>(null);
  const [marked, setMarked] = React.useState<Set<string>>(new Set());
  const [follow, setFollow] = React.useState(true);
  const [done, setDone] = React.useState<Done | null>(null);
  const [error, setError] = React.useState<string | null>(null);
  const [pending, start] = React.useTransition();

  const search = (e: React.FormEvent) => {
    e.preventDefault();
    setError(null); setDone(null); setPreview(null); setMarked(new Set());
    start(async () => {
      const r = await previewByOabAction({ oabNumber: number, oabUf: uf });
      if (r.ok && r.data) setPreview(r.data);
      else setError((!r.ok && ((r.fieldErrors ? Object.values(r.fieldErrors).flat().filter(Boolean).join(" ") : "") || r.message)) || "Não foi possível consultar.");
    });
  };
  const save = () => start(async () => {
    if (!preview) return;
    setError(null);
    const r = await importFromOabAction({ oabNumber: preview.oabNumber, oabUf: preview.oabUf, numbers: [...marked], follow });
    if (r.ok && r.data) { setDone(r.data); setPreview(null); }
    else setError((!r.ok && r.message) || "Não foi possível cadastrar.");
  });
  const open = preview?.processes.filter((p) => !p.registered) ?? [];
  const toggle = (n: string) => setMarked((cur) => { const next = new Set(cur); if (!next.delete(n) && next.size < MAX_SELECT) next.add(n); return next; });

  return (
    <div className="space-y-4" data-testid="oab-finder">
      <Card><CardBody>
        <form onSubmit={search} className="flex flex-wrap items-end gap-3">
          <Field label="Número da OAB" htmlFor="oab-number"><Input id="oab-number" inputMode="numeric" maxLength={12} required value={number} onChange={(e) => setNumber(e.target.value.replace(/\D/g, ""))} /></Field>
          <Field label="UF" htmlFor="oab-uf"><Select id="oab-uf" required value={uf} onChange={(e) => setUf(e.target.value)}><option value="">UF</option>{ufs.map((u) => <option key={u} value={u}>{u}</option>)}</Select></Field>
          <Button type="submit" loading={pending}>Buscar publicações</Button>
        </form>
      </CardBody></Card>
      {error ? <Alert tone="error">{error}</Alert> : null}
      {done ? (
        <Alert tone={done.followError ? "warning" : "success"}>
          <p>{done.created} {plural(done.created, "processo cadastrado", "processos cadastrados")}{done.total > done.created ? ` de ${done.total} marcados (os demais já existiam, ou o plano não comporta)` : ""}.{done.followed && !done.followError ? " A OAB passou a ser acompanhada no Diário." : ""}</p>
          {done.followError ? <p>{done.followError}</p> : null}
          <p className="mt-1 flex flex-wrap gap-3"><Link className="underline" href="/processos">Ver processos</Link><Link className="underline" href="/escritorio/juridico/publicacoes">Ver publicações</Link>{done.batchId && done.total > done.created ? <Link className="underline" href={`/processos/importar/${done.batchId}`}>Ver o que ficou de fora</Link> : null}</p>
        </Alert>
      ) : null}
      {preview ? (
        preview.processes.length === 0 ? <Alert tone="info">Nenhuma publicação para a OAB {preview.oabUf} {preview.oabNumber} entre {formatYmd(preview.from)} e {formatYmd(preview.to)}. Isso não quer dizer que não haja processos.</Alert> : (
          <Card><CardBody className="space-y-3">
            <p className="text-sm">{preview.processes.length} {plural(preview.processes.length, "processo com publicação recente", "processos com publicação recente")} da OAB {preview.oabUf} {preview.oabNumber}, de {formatYmd(preview.from)} a {formatYmd(preview.to)}.{preview.truncated ? " Há mais publicações do que cabe nesta busca: a lista está incompleta." : ""}</p>
            {open.length ? <Button size="sm" variant="secondary" onClick={() => setMarked(marked.size ? new Set() : new Set(open.slice(0, MAX_SELECT).map((p) => p.number)))}>{marked.size ? "Desmarcar todos" : "Marcar todos"}</Button> : null}
            <ul className="divide-y divide-border rounded-md border border-border">
              {preview.processes.map((p) => (
                <li key={p.number}>
                  <label className="flex items-start gap-3 p-3 text-sm">
                    <input type="checkbox" className="mt-1" disabled={p.registered} checked={marked.has(p.number)} onChange={() => toggle(p.number)} />
                    <span className="min-w-0">
                      <span className="block font-medium tabular-nums">{p.number}{p.registered ? <span className="ml-2 text-xs font-normal text-muted">já cadastrado</span> : null}</span>
                      <span className="block text-xs text-muted">{[p.court, p.unit, p.kind].filter(Boolean).join(" · ")}</span>
                      <span className="block text-xs text-muted">{p.publications} {plural(p.publications, "publicação", "publicações")}{p.lastDate ? ` · última em ${formatYmd(p.lastDate)}` : ""}</span>
                    </span>
                  </label>
                </li>
              ))}
            </ul>
            <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={follow} onChange={(e) => setFollow(e.target.checked)} /> Acompanhar esta OAB no Diário e trazer as publicações</label>
            <Button loading={pending} disabled={!marked.size && !follow} onClick={save}>{marked.size ? `Cadastrar ${marked.size} ${plural(marked.size, "processo", "processos")}` : "Só acompanhar a OAB"}</Button>
          </CardBody></Card>
        )
      ) : null}
    </div>
  );
}
