"use client";

import Link from "next/link";
import { useState } from "react";
import { ArrowUpRight, BookOpen, Search } from "lucide-react";
import { GLOSSARY } from "./glossary";
import type { HelpGuide } from "./guides";
import { filterGuides } from "./search";

export function HelpCenter({ guides, officeAdmins = [], initialQuery = "", showWords = false }: { guides: HelpGuide[]; officeAdmins?: string[]; initialQuery?: string; showWords?: boolean }) {
  const [query, setQuery] = useState(initialQuery);
  const [area, setArea] = useState("Todos");
  const [limit, setLimit] = useState(12);
  const [words, setWords] = useState(showWords);
  const areas = ["Todos", ...new Set(guides.map(g => g.area))];
  const filtered = filterGuides(area === "Todos" ? guides : guides.filter(g => g.area === area), query);
  const shown = filtered.slice(0, limit);
  return <div className="mx-auto max-w-5xl space-y-6 pb-16">
    <header className="space-y-2"><p className="flex items-center gap-2 text-sm text-primary-text"><BookOpen className="h-4 w-4" aria-hidden />Central de ajuda</p><h1 className="text-2xl font-semibold">Como podemos ajudar?</h1><p className="max-w-2xl text-sm text-muted">Conheça os caminhos do LegalOS e consulte o passo a passo para usar cada área. Se está começando, abra o guia Preparar o escritório. Use os filtros para consultar um assunto ou busque uma dúvida específica.</p>
      <button type="button" aria-expanded={words} aria-controls="ajuda-palavras" onClick={() => setWords(!words)} className="cursor-pointer rounded-lg border border-border px-3 py-2 text-sm text-primary-text hover:bg-surface-2">O que significa cada palavra</button>
    </header>
    {words ? <section id="ajuda-palavras" aria-label="O que significa cada palavra" className="rounded-xl border border-border bg-surface p-4"><dl className="grid gap-3 text-sm sm:grid-cols-2">{GLOSSARY.map(([term, meaning]) => <div key={term}><dt className="font-medium">{term}</dt><dd className="text-muted">{meaning}</dd></div>)}</dl></section> : null}
    <div className="rounded-xl border border-border bg-surface p-4 space-y-4">
      <label className="relative block"><span className="sr-only">Buscar na ajuda</span><Search className="absolute left-3 top-3 h-4 w-4 text-muted" aria-hidden /><input type="search" value={query} onChange={e => { setQuery(e.target.value); setLimit(12); }} placeholder="Busque por tarefa ou assunto…" className="h-10 w-full rounded-lg border border-border bg-surface-2 pl-10 pr-3 text-sm focus:outline-primary" /></label>
      <div role="group" aria-label="Filtrar ajuda por área" className="flex flex-wrap gap-2">{areas.map(a => <button key={a} type="button" aria-pressed={area === a} onClick={() => { setArea(a); setLimit(12); }} className={`rounded-full border px-3 py-1.5 text-sm ${area === a ? "border-primary bg-primary/15 text-primary-text" : "border-border text-muted hover:bg-surface-2"}`}>{a}<span aria-hidden className="ml-1.5 text-xs opacity-70">{a === "Todos" ? guides.length : guides.filter(g => g.area === a).length}</span></button>)}</div>
    </div>
    <p role="status" className="text-sm text-muted">{filtered.length} {filtered.length === 1 ? "guia encontrado" : "guias encontrados"}</p>
    {filtered.length ? <div className="space-y-3">{shown.map(g => <details id={`guia-${g.id}`} key={`${area}-${query}-${g.id}`} className="group rounded-xl border border-border bg-surface" open={query.trim() ? true : undefined}>
      <summary className="cursor-pointer rounded-xl p-4 focus-visible:outline-primary"><span className="ml-1 text-xs text-primary-text">{g.area}</span><h2 className="mt-1 inline text-base font-semibold"> · {g.title}</h2><p className="mt-1 text-sm text-muted">{g.description}</p></summary>
      <div className="space-y-4 border-t border-border p-4"><ol className="list-decimal space-y-3 pl-5 text-sm leading-relaxed">{g.steps.map(step => <li key={step}>{step}</li>)}</ol>{g.note ? <p className="rounded-lg bg-surface-2 p-3 text-sm text-muted">{g.note}</p> : null}{g.links.length ? <div className="flex flex-wrap gap-2">{g.links.map(link => <Link key={link.href} href={link.href} className="inline-flex items-center gap-2 rounded-lg border border-border px-3 py-2 text-sm text-primary-text hover:bg-surface-2">{link.label}<ArrowUpRight aria-hidden className="h-4 w-4" /></Link>)}</div> : null}</div>
    </details>)}{shown.length < filtered.length ? <button type="button" onClick={() => setLimit(limit + 12)} className="w-full rounded-lg border border-border p-3 text-sm text-primary-text hover:bg-surface-2">Mostrar mais guias ({filtered.length - shown.length} restantes)</button> : null}</div> : <div className="rounded-xl border border-border p-6"><p className="font-medium">Nenhum guia encontrado</p><p className="mt-1 text-sm text-muted">Tente outra palavra ou consulte todas as áreas.</p><button type="button" onClick={() => { setQuery(""); setArea("Todos"); setLimit(12); }} className="mt-3 text-sm text-primary-text underline">Limpar busca e filtros</button></div>}
    {officeAdmins.length ? <p className="rounded-xl border border-border bg-surface p-4 text-sm"><strong>Não achou?</strong> Pergunte a quem administra o escritório: {officeAdmins.join(", ")}.</p> : null}
  </div>;
}
