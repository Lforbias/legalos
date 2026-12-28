"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { Search } from "lucide-react";
import * as React from "react";
import { EVOLUTION_NAV } from "@/config/evolution-navigation";
import { NAV_ITEMS } from "@/config/navigation";
import { formatPhone } from "@/lib/format/phone";
import { searchKey } from "@/lib/text/search-key";

type MemberHit = { id: string; name: string; email: string; role: string };
type ClientHit = { id: string; name: string; document: string | null; type: "PERSON" | "COMPANY"; phone?: string | null };
type CaseHit = { id: string; title: string; number: string | null };
type GuideHit = { id: string; title: string };
const NO_KEYS: string[] = [];

/** Ligar, copiar o número ou abrir a conversa na ficha, sem precisar procurar o telefone no cadastro. */
function PhoneActions({ id, name, phone, whatsapp, onGo }: { id: string; name: string; phone: string; whatsapp: boolean; onGo: () => void }) {
  const [copied, setCopied] = React.useState(false);
  const cls = "rounded px-1.5 py-0.5 text-xs text-primary-text hover:underline";
  return (
    <div className="flex flex-wrap gap-1 px-1 pb-1">
      <a href={`tel:${phone}`} className={cls} aria-label={`Ligar para ${name}`}>Ligar</a>
      <button type="button" className={`${cls} cursor-pointer`} aria-label={`Copiar telefone de ${name}`} onClick={() => void navigator.clipboard.writeText(formatPhone(phone)).then(() => setCopied(true), () => setCopied(false))}>{copied ? "Copiado" : "Copiar"}</button>
      {whatsapp ? <Link href={`/clientes/${id}#conversar`} onClick={onGo} className={cls} aria-label={`WhatsApp de ${name}`}>WhatsApp</Link> : null}
    </div>
  );
}

/** Busca global: páginas do sistema (permitidas), membros, clientes e processos. Amplia-se a cada módulo. */
export function GlobalSearch({ visibleKeys, evolutionKeys = NO_KEYS, idSuffix = "", autoFocus = false, canCreateClient = false }: { visibleKeys: string[]; evolutionKeys?: string[]; idSuffix?: string; autoFocus?: boolean; canCreateClient?: boolean }) {
  const router = useRouter();
  const [q, setQ] = React.useState("");
  const [open, setOpen] = React.useState(false);
  const [members, setMembers] = React.useState<MemberHit[]>([]);
  const [clients, setClients] = React.useState<ClientHit[]>([]);
  const [cases, setCases] = React.useState<CaseHit[]>([]);
  const [guides, setGuides] = React.useState<GuideHit[]>([]);
  const [active, setActive] = React.useState(0); // resultado marcado pelas setas; o primeiro já vem marcado
  const [error, setError] = React.useState(false);
  const [answered, setAnswered] = React.useState(""); // termo cuja resposta já chegou
  const ref = React.useRef<HTMLDivElement>(null);
  const inputRef = React.useRef<HTMLInputElement>(null);

  const pages = React.useMemo(() => {
    const term = searchKey(q.trim());
    if (term.length < 1) return [];
    // o menu lateral tem telas (Publicações, Honorários…) que não estão em NAV_ITEMS
    const nav = NAV_ITEMS.filter((n) => visibleKeys.includes(n.key));
    const extra = EVOLUTION_NAV.filter((n, i) => evolutionKeys.includes(n.key) && !nav.some((p) => p.href === n.href) && EVOLUTION_NAV.findIndex((o) => o.href === n.href) === i);
    return [...nav, ...extra].filter((n) => searchKey(n.label).includes(term)).slice(0, 5);
  }, [q, visibleKeys, evolutionKeys]);

  React.useEffect(() => {
    const term = q.trim();
    if (term.length < 2) return;
    const ctrl = new AbortController();
    const t = setTimeout(async () => {
      try {
        const res = await fetch(`/api/search?q=${encodeURIComponent(term)}`, { signal: ctrl.signal });
        if (!res.ok) throw new Error(String(res.status));
        const json = (await res.json()) as { members: MemberHit[]; clients: ClientHit[]; cases: CaseHit[]; guides?: GuideHit[] };
        setMembers(json.members);
        setClients(json.clients);
        setCases(json.cases);
        setGuides(json.guides ?? []);
        setError(false);
        setAnswered(term);
      } catch (e) {
        if ((e as Error).name !== "AbortError") {
          setError(true);
          setAnswered(term);
        }
      }
    }, 250);
    return () => {
      clearTimeout(t);
      ctrl.abort();
    };
  }, [q]);

  React.useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        inputRef.current?.focus();
      }
      if (e.key === "Escape") setOpen(false);
    };
    const onDown = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("keydown", onKey);
    document.addEventListener("mousedown", onDown);
    return () => {
      document.removeEventListener("keydown", onKey);
      document.removeEventListener("mousedown", onDown);
    };
  }, []);

  const enough = q.trim().length >= 2;
  const searching = enough && answered !== q.trim();
  const shownMembers = enough ? members : [];
  const shownClients = enough ? clients : [];
  const shownCases = enough ? cases : [];
  const showPanel = open && q.trim().length > 0;
  const shownGuides = enough ? guides : [];
  const panelId = `global-search-results${idSuffix}`;
  const helpHref = `/ajuda?q=${encodeURIComponent(q.trim())}`;
  const clientHref = (c: ClientHit) => `/clientes/${c.id}`;
  const caseHref = (c: CaseHit) => `/processos/${c.id}`;
  const guideHref = (g: GuideHit) => `/ajuda?q=${encodeURIComponent(g.title)}`;
  const memberHref = (m: MemberHit) => `/configuracoes/equipe?q=${encodeURIComponent(m.email)}`;
  const found = pages.length + shownClients.length + shownCases.length + shownGuides.length + shownMembers.length;
  // mesma ordem em que aparecem na tela: é por ela que as setas andam
  const hrefs = [...pages.map((p) => p.href), ...shownClients.map(clientHref), ...shownCases.map(caseHref), ...shownGuides.map(guideHref), ...shownMembers.map(memberHref)];
  const nothing = [
    ...(visibleKeys.includes("documents") ? [{ href: `/documentos?q=${encodeURIComponent(q.trim())}`, label: "Buscar em Documentos" }] : []),
    ...(canCreateClient ? [{ href: `/clientes/novo?nome=${encodeURIComponent(q.trim())}`, label: "Cadastrar cliente" }] : []),
    { href: helpHref, label: "Procurar na Ajuda" },
  ];
  if (enough && !searching && !found) hrefs.push(...nothing.map((n) => n.href));
  const current = Math.min(active, Math.max(0, hrefs.length - 1));
  const hit = (href: string, className = "block") => ({
    href,
    id: `${panelId}-${hrefs.indexOf(href)}`,
    onClick: () => setOpen(false),
    "data-active": hrefs.indexOf(href) === current || undefined,
    className: `${className} rounded-md px-2.5 py-1.5 text-sm hover:bg-surface-2 data-[active]:bg-surface-2`,
  });
  const onInputKey = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (!showPanel || !hrefs.length) return;
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      const next = (current + (e.key === "ArrowDown" ? 1 : hrefs.length - 1)) % hrefs.length;
      setActive(next);
      document.getElementById(`${panelId}-${next}`)?.scrollIntoView({ block: "nearest" });
    } else if (e.key === "Enter") {
      e.preventDefault();
      setOpen(false);
      router.push(hrefs[current]!);
    }
  };
  return (
    <div
      ref={ref}
      className="relative w-full max-w-lg"
      // Tab para fora da busca fecha a lista; clique fora já é tratado pelo mousedown
      onBlur={(e) => {
        if (e.relatedTarget && !e.currentTarget.contains(e.relatedTarget)) setOpen(false);
      }}
    >
      <label htmlFor={`global-search${idSuffix}`} className="sr-only">
        Busca global
      </label>
      <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted" aria-hidden />
      <input
        ref={inputRef}
        autoFocus={autoFocus}
        id={`global-search${idSuffix}`}
        type="search"
        value={q}
        onChange={(e) => {
          setQ(e.target.value);
          setActive(0);
          setOpen(true);
        }}
        onKeyDown={onInputKey}
        aria-controls={showPanel ? panelId : undefined}
        aria-activedescendant={showPanel && hrefs.length ? `${panelId}-${current}` : undefined}
        onFocus={() => setOpen(true)}
        placeholder={idSuffix ? "Buscar clientes, processos, páginas…" : "Buscar clientes, processos, páginas…  (Ctrl/⌘ K)"}
        autoComplete="off"
        className="h-10 w-full rounded-lg border border-border/60 bg-surface pl-10 pr-3 text-sm transition-colors placeholder:text-muted/70 focus:border-primary focus:bg-surface"
      />
      <p aria-live="polite" className="sr-only">{showPanel && enough && !searching ? (found === 0 ? "Sem resultados" : found === 1 ? "1 resultado" : `${found} resultados`) : ""}</p>
      {showPanel ? (
        <div id={panelId} className="lo-pop absolute left-0 right-0 z-50 mt-2 max-h-96 overflow-y-auto rounded-lg border border-border bg-surface p-1 shadow-xl shadow-black/30">
          {pages.length ? (
            <div>
              <p className="px-2.5 py-1 text-[11px] font-medium uppercase tracking-wide text-muted">Páginas</p>
              {pages.map((p) => (
                <Link key={p.key} {...hit(p.href, "flex items-center gap-2")}>
                  <p.icon className="h-4 w-4 text-muted" aria-hidden /> {p.label}
                </Link>
              ))}
            </div>
          ) : null}
          {shownClients.length ? (
            <div>
              <p className="px-2.5 py-1 text-[11px] font-medium uppercase tracking-wide text-muted">Clientes</p>
              {shownClients.map((c) => (
                <div key={c.id}>
                  <Link {...hit(clientHref(c))}>
                    {c.name} <span className="text-xs text-muted">· {c.type === "PERSON" ? "Pessoa física" : "Pessoa jurídica"}{c.phone ? ` · ${formatPhone(c.phone)}` : ""}</span>
                  </Link>
                  {c.phone ? <PhoneActions id={c.id} name={c.name} phone={c.phone} whatsapp={visibleKeys.includes("whatsapp")} onGo={() => setOpen(false)} /> : null}
                </div>
              ))}
            </div>
          ) : null}
          {shownCases.length ? (
            <div>
              <p className="px-2.5 py-1 text-[11px] font-medium uppercase tracking-wide text-muted">Processos</p>
              {shownCases.map((c) => (
                <Link key={c.id} {...hit(caseHref(c))}>
                  {c.title} {c.number ? <span className="text-xs text-muted">· {c.number}</span> : null}
                </Link>
              ))}
            </div>
          ) : null}
          {shownGuides.length ? (
            <div>
              <p className="px-2.5 py-1 text-[11px] font-medium uppercase tracking-wide text-muted">Ajuda</p>
              {shownGuides.map((g) => (
                <Link key={g.id} {...hit(guideHref(g))}>{g.title}</Link>
              ))}
            </div>
          ) : null}
          {shownMembers.length ? (
            <div>
              <p className="px-2.5 py-1 text-[11px] font-medium uppercase tracking-wide text-muted">Equipe</p>
              {shownMembers.map((m) => (
                <Link key={m.id} {...hit(memberHref(m))}>
                  {m.name} <span className="text-xs text-muted">· {m.email} · {m.role}</span>
                </Link>
              ))}
            </div>
          ) : null}
          {searching ? (
            <p role="status" className="px-2.5 py-3 text-sm text-muted">Buscando…</p>
          ) : !found ? (
            <>
              <p className="px-2.5 py-3 text-sm text-muted">{!enough ? "Digite pelo menos 2 letras." : error ? "Não foi possível buscar agora." : "Nada encontrado. A busca procura clientes, processos, equipe, páginas e guias."}</p>
              {enough ? nothing.map((n) => <Link key={n.href} {...hit(n.href, "block text-primary-text")}>{n.label}</Link>) : null}
            </>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
