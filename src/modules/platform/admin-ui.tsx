import Link from "next/link";

export function Kpi({ label, value, hint, featured = false, href }: { label: string; value: string | number; hint?: string; /** Cartão escuro: o número principal da tela. */ featured?: boolean; /** Abre a lista de quem está no número. */ href?: string }) {
  const box = `block rounded-xl border p-4 ${featured ? "border-fg bg-fg text-bg" : "border-border bg-surface"}`;
  const body = (
    <>
      <p className={`admin-eyebrow ${featured ? "!text-bg/75" : ""}`}>{label}</p>
      <p className="admin-serif mt-2 text-[30px] leading-none tabular-nums">{value}</p>
      {hint ? <p className={`mt-2 text-xs ${featured ? "text-bg/75" : "text-muted"}`}>{hint}</p> : null}
    </>
  );
  return href ? <Link href={href} className={`${box} hover:opacity-85`}>{body}</Link> : <div className={box}>{body}</div>;
}

export function AdminSection({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section aria-label={title} className="mb-6">
      <h2 className="admin-eyebrow mb-2">{title}</h2>
      {children}
    </section>
  );
}
