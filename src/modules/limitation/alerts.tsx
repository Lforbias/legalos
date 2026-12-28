import Link from "next/link";
import type { LimitationView } from "@/server/services/limitation.service";

/** Topo do dia: o que está sem data ou a até 90 dias do limite para ajuizar. */
export function LimitationAlerts({ clocks }: { clocks: LimitationView[] }) {
  if (!clocks.length) return null;
  return (
    <section aria-labelledby="lobby-limitation" className="mb-3 rounded-xl border border-warning/40 bg-surface p-4" data-testid="lobby-limitation">
      <h2 id="lobby-limitation" className="text-base font-semibold">Prazo para ajuizar</h2>
      <ul className="mt-2">
        {clocks.slice(0, 5).map((c) => (
          <li key={c.id} className="border-t border-border/70 py-2 text-sm">
            <Link href={c.href} className="flex flex-wrap items-center justify-between gap-2 hover:text-primary-text">
              <span className="min-w-0 truncate font-medium">{c.name}</span>
              <span className={c.daysLeft !== null && c.daysLeft <= 30 ? "text-danger" : "text-warning"}>{c.text}</span>
            </Link>
          </li>
        ))}
      </ul>
      {clocks.length > 5 ? <p className="text-xs text-muted">E mais {clocks.length - 5}. Veja o funil em Comercial e os processos.</p> : null}
    </section>
  );
}
