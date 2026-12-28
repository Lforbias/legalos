import Link from "next/link";
import { cn } from "@/lib/utils";
import { LinkPending } from "./link-pending";

/** Abas que ligam telas com endereço próprio (cada uma mantém sua rota e seus filtros). */
export function SectionLinks({ label, current, links }: { label: string; current: string; links: { href: string; label: string }[] }) {
  if (links.length < 2) return null;
  return (
    <nav aria-label={label} className="mb-5 flex flex-wrap gap-1.5 print:hidden">
      {links.map((l) => (
        <Link key={l.href} href={l.href} aria-current={l.href === current ? "page" : undefined}
          className={cn("relative whitespace-nowrap rounded-lg px-3.5 py-2 text-sm transition-colors focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-primary", l.href === current ? "bg-ink font-medium text-on-ink" : "text-muted hover:bg-surface hover:text-fg")}>
          {l.label}
          <LinkPending className="absolute right-0 top-0 h-3 w-3" />
        </Link>
      ))}
    </nav>
  );
}
