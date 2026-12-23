import Link from "next/link";
import { Gavel } from "lucide-react";
import { buttonVariants } from "@/components/ui/button";
import { formatYmd } from "@/lib/dates/ymd";
import type { TenantContext } from "@/server/context";
import { listPendingHearings } from "@/server/services/hearing-outcome.service";

const SHOWN = 5;

/** "O que aconteceu?" das audiências recentes. Some sozinho quando não há nada a registrar. */
export async function PendingHearings({ ctx }: { ctx: TenantContext }) {
  const items = await listPendingHearings(ctx);
  if (!items.length) return null;
  return (
    <section aria-label="Audiências sem resultado" data-testid="pending-hearings" className="overflow-hidden rounded-xl border border-warning/40 bg-surface">
      <h2 className="flex items-center gap-2 border-b border-border bg-warning-bg px-3 py-2 text-sm font-medium">
        <Gavel className="h-4 w-4 shrink-0 text-warning" aria-hidden />
        {items.length === 1 ? "1 audiência esperando o resultado" : `${items.length} audiências esperando o resultado`}
      </h2>
      <ul className="divide-y divide-border">
        {items.slice(0, SHOWN).map((e) => (
          <li key={e.id} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2.5">
            <div className="min-w-0 flex-1 basis-48">
              <p className="break-words text-sm font-medium">{e.title}</p>
              <p className="truncate text-xs text-muted">{formatYmd(e.date)}{e.startTime ? `, ${e.startTime}` : ""}{e.caseTitle ? ` · ${e.caseTitle}` : ""}</p>
            </div>
            <Link href={`/agenda/${e.id}/resultado`} className={buttonVariants({ variant: "secondary", size: "sm" })}>O que aconteceu?</Link>
          </li>
        ))}
      </ul>
      {items.length > SHOWN ? <p className="border-t border-border px-3 py-2 text-xs text-muted">Mais {items.length - SHOWN} aparecem conforme você registra.</p> : null}
    </section>
  );
}
