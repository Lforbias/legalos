import Link from "next/link";
import { Activity, CircleDollarSign, Files, LayoutDashboard, Newspaper, Users } from "lucide-react";
import { cn } from "@/lib/utils";

type CaseTab = { key: string; label: string; count?: number };

// Uma fileira só. Cada botão abre a primeira visão dele; quando há mais de uma, elas aparecem como filtros pequenos.
// `hidden`: visões que abrem de dentro da página (o portal tem botão no Resumo). Partes e equipe ficam na mesma tela.
const GROUPS: { label: string; icon: typeof Activity; keys: string[]; hidden?: string[] }[] = [
  { label: "Resumo", icon: LayoutDashboard, keys: ["resumo"], hidden: ["portal"] },
  { label: "Andamentos", icon: Newspaper, keys: ["andamentos", "publicacoes", "intimacoes", "recursos"] },
  { label: "Atividades", icon: Activity, keys: ["historico", "notas"] },
  { label: "Documentos", icon: Files, keys: ["documentos", "peticoes"] },
  { label: "Financeiro", icon: CircleDollarSign, keys: ["valores"] },
  { label: "Partes e equipe", icon: Users, keys: ["partes"], hidden: ["equipe"] },
];

export function CaseSectionsNav({ base, current, tabs }: { base: string; current: string; tabs: CaseTab[] }) {
  const available = new Map(tabs.map((tab) => [tab.key, tab]));
  const groups = GROUPS.map((group) => ({ ...group, tabs: group.keys.flatMap((key) => available.has(key) ? [available.get(key)!] : []) }))
    .filter((group) => group.tabs.length > 0);
  const activeGroup = groups.find((group) => group.tabs.some((tab) => tab.key === current) || group.hidden?.includes(current)) ?? groups[0];
  if (!activeGroup) return null;

  return (
    <nav aria-label="Seções do processo" className="mb-4">
      <div className="flex gap-1 overflow-x-auto border-b border-border sm:flex-wrap">
        {groups.map((group) => {
          const active = group === activeGroup;
          const Icon = group.icon;
          const defaultTab = group.tabs[0]!;
          const pending = group.tabs.find((tab) => tab.key === "publicacoes")?.count;
          return (
            <Link
              key={group.label}
              href={`${base}?aba=${defaultTab.key}`}
              aria-current={active ? (current === defaultTab.key ? "page" : "true") : undefined}
              className={cn(
                "inline-flex min-h-11 shrink-0 items-center gap-2 border-b-2 px-3 py-2 text-sm font-medium transition-colors focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-primary",
                active ? "border-primary text-primary-text" : "border-transparent text-muted hover:text-fg",
              )}
            >
              <Icon className="h-4 w-4 shrink-0" aria-hidden />
              <span>{group.label}</span>
              {pending ? <span className="rounded-full bg-warning-bg px-1.5 text-xs text-warning">{pending}<span className="sr-only"> publicação(ões) não tratada(s)</span></span> : null}
            </Link>
          );
        })}
      </div>
      {activeGroup.tabs.length > 1 ? <div className="mt-3 flex gap-1.5 overflow-x-auto sm:flex-wrap" role="group" aria-label={`Visões de ${activeGroup.label}`}>
        {activeGroup.tabs.map((tab) => {
          const active = tab.key === current;
          return (
            <Link
              key={tab.key}
              href={`${base}?aba=${tab.key}`}
              aria-current={active ? "true" : undefined}
              className={cn(
                "inline-flex min-h-8 shrink-0 items-center gap-1.5 rounded-full border px-3 py-1 text-sm focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary",
                active ? "border-primary bg-info-bg text-primary-text" : "border-border text-muted hover:text-fg",
              )}
            >
              {tab.label}
              {tab.count != null ? <span className="rounded-full bg-surface-2 px-1.5 text-xs text-muted">{tab.count}</span> : null}
            </Link>
          );
        })}
      </div> : null}
    </nav>
  );
}
