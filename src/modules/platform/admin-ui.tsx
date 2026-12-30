export function Kpi({ label, value, hint, featured = false }: { label: string; value: string | number; hint?: string; /** Cartão escuro: o número principal da tela. */ featured?: boolean }) {
  return (
    <div className={`rounded-xl border p-4 ${featured ? "border-fg bg-fg text-bg" : "border-border bg-surface"}`}>
      <p className={`admin-eyebrow ${featured ? "!text-bg/75" : ""}`}>{label}</p>
      <p className="admin-serif mt-2 text-[30px] leading-none tabular-nums">{value}</p>
      {hint ? <p className={`mt-2 text-xs ${featured ? "text-bg/75" : "text-muted"}`}>{hint}</p> : null}
    </div>
  );
}

export function AdminSection({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section aria-label={title} className="mb-6">
      <h2 className="admin-eyebrow mb-2">{title}</h2>
      {children}
    </section>
  );
}
