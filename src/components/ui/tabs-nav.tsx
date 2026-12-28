import Link from "next/link";
import { cn } from "@/lib/utils";
import { SectionSelect } from "./section-select";
import { LinkPending } from "@/components/layout/link-pending";

/** Abas por URL (?aba=...). Renderizado no servidor: cada aba carrega apenas os dados de que precisa. */
export function TabsNav({ base, current, tabs, compactOnMobile = false, wrap = false }: { /** Muitas abas: quebram em mais linhas em vez de rolar para o lado. */ wrap?: boolean; base: string; current: string; tabs: { key: string; label: string; count?: number }[]; compactOnMobile?: boolean }) {
  return (
    <nav aria-label="Seções" className="mb-5 min-w-0">
      {compactOnMobile ? <div className="sm:hidden"><SectionSelect base={base} current={current} tabs={tabs} /></div> : null}
      <div className={cn("gap-1.5 overflow-x-auto pb-0.5", compactOnMobile ? "hidden sm:flex" : "flex", wrap && "flex-wrap overflow-visible")}>
      {tabs.map((t) => {
        const active = t.key === current;
        return (
          <Link
            key={t.key}
            href={`${base}?aba=${t.key}`}
            aria-current={active ? "page" : undefined}
            className={cn(
              "relative whitespace-nowrap rounded-lg px-3.5 py-2 text-sm transition-colors focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-primary",
              active ? "bg-ink font-medium text-on-ink" : "text-muted hover:bg-surface hover:text-fg",
            )}
          >
            {t.label}
            <LinkPending className="absolute right-0 top-0 h-3 w-3" />
            {t.count != null ? <span className="ml-1.5 rounded-md bg-surface-2 px-1.5 text-[11px] text-muted">{t.count}</span> : null}
          </Link>
        );
      })}
      </div>
    </nav>
  );
}
