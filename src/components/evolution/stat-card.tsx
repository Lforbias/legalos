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
}: {
  icon: LucideIcon;
  label: string;
  value: string | number;
  detail?: string;
  detailHref?: string;
  href?: string;
  color?: string;
}) {
  return (
    <div className={cn("relative rounded-xl border border-border bg-surface p-4", href && "transition-shadow focus-within:ring-2 focus-within:ring-primary hover:shadow-md")}>
      {href ? <Link href={href} className="absolute inset-0 z-0 rounded-xl focus-visible:outline-none" aria-label={`${label}: ${value}. Abrir a lista`} /> : null}
      <div className="pointer-events-none flex items-center gap-3">
        <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg" style={{ background: color ? `${color}18` : undefined }}>
          <Icon className="h-4 w-4" style={color ? { color } : undefined} aria-hidden />
        </span>
        <div className="min-w-0">
          <p className="text-[12px] text-muted">{label}</p>
          <p className="text-xl font-semibold tracking-tight">{value}</p>
          {detail ? (
            detailHref ? <Link href={detailHref} className="pointer-events-auto relative z-10 text-[11px] text-muted underline underline-offset-2 hover:text-fg">{detail}</Link> : <p className="text-[11px] text-muted">{detail}</p>
          ) : null}
        </div>
      </div>
    </div>
  );
}
