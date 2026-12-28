import Link from "next/link";
import type { LucideIcon } from "lucide-react";
import { cn } from "@/lib/utils";

/**
 * Cartão de número. Com `href`, o cartão inteiro abre a lista que compõe o número; com `detailHref`, o texto de detalhe
 * (ex.: "6 nos próximos 7 dias") abre a sua própria lista. Sem `href`, é só informativo.
 */
export function StatCard({
  icon: Icon,
  label,
  value,
  detail,
  detailHref,
  href,
  color,
  alert = false,
}: {
  icon: LucideIcon;
  label: string;
  value: string | number;
  detail?: string;
  detailHref?: string;
  href?: string;
  color?: string;
  /** Há algo vencido ou atrasado: o único caso em que o cartão ganha cor. */
  alert?: boolean;
}) {
  return (
    <div data-alert={alert || undefined} className={cn("stat-card relative rounded-2xl border border-border/60 bg-surface p-4", href && "transition-shadow focus-within:ring-2 focus-within:ring-primary hover:shadow-md")}>
      {href ? <Link href={href} className="absolute inset-0 z-0 rounded-xl focus-visible:outline-none" aria-label={`${label}: ${value}. Abrir a lista`} /> : null}
      <div className="pointer-events-none">
        <div className="flex items-start justify-between gap-2">
          <p className="text-[13px] opacity-75">{label}</p>
          <Icon className="h-4 w-4 shrink-0 text-muted" style={color ? { color } : undefined} aria-hidden />
        </div>
        <p className="mt-6 break-words text-[40px] font-medium leading-none tracking-[-0.045em] tabular-nums in-data-alert:text-danger">{value}</p>
        {detail ? (
          detailHref ? <Link href={detailHref} className="pointer-events-auto relative z-10 mt-2 inline-block text-xs text-muted underline underline-offset-2 hover:text-fg">{detail}</Link> : <p className="mt-2 text-xs text-muted">{detail}</p>
        ) : null}
      </div>
    </div>
  );
}
