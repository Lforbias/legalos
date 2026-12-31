import { QUESTIONS } from "@/lib/admin/wave11";
import { answerQuestion } from "@/server/services/platform-wave11.service";
import type { Metadata } from "next";
import Link from "next/link";
import { PageHeader } from "@/components/layout/page-header";
import { buttonVariants } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/form";
import { AdminSection } from "@/modules/platform/admin-ui";
import { requirePlatform } from "@/server/platform";
import { searchEverything } from "@/server/services/platform-ops.service";

export const metadata: Metadata = { title: "Administração — busca" };
export const dynamic = "force-dynamic";

export default async function SearchPage({ searchParams }: { searchParams: Promise<{ q?: string }> }) {
  const { pc } = await requirePlatform();
  const q = (await searchParams).q ?? "";
  const r = await searchEverything(pc, q);
  const answer = q ? await answerQuestion(pc, q) : null;
  return (
    <div>
      <PageHeader title="Busca geral" description="Escritórios e pessoas. Conteúdo dos escritórios não entra na busca." />
      <form method="get" className="mb-4 flex gap-2" role="search" aria-label="Busca geral">
        <Input name="q" aria-label="Buscar" defaultValue={r.q} placeholder="Nome, e-mail ou uma pergunta" autoFocus className="w-full sm:w-80" />
        <button type="submit" className={buttonVariants({ variant: "secondary" })}>Buscar</button>
      </form>
      {answer ? <Card className="mb-4 p-4 text-sm" ><p role="status">{answer.text} <Link href={answer.href} className="underline">Ver</Link></p></Card> : null}
      <details className="mb-4 text-sm">
        <summary className="cursor-pointer select-none text-muted">Perguntas que a busca responde</summary>
        <ul className="mt-2 space-y-1">{QUESTIONS.map((x) => <li key={x.key}><Link href={`/admin/busca?q=${encodeURIComponent(x.ask)}`} className="underline">{x.ask}</Link></li>)}</ul>
      </details>
      {r.q.length >= 2 ? (
        <>
          <Results title={`Escritórios (${r.offices.length})`} rows={r.offices.map((o) => ({ id: o.id, label: o.name, detail: o.slug, href: `/admin/escritorios?q=${encodeURIComponent(o.slug)}` }))} />
          <Results title={`Pessoas (${r.users.length})`} rows={r.users.map((u) => ({ id: u.id, label: u.name, detail: u.email, href: `/admin/usuarios?q=${encodeURIComponent(u.email)}` }))} />
        </>
      ) : null}
    </div>
  );
}

function Results({ title, rows }: { title: string; rows: { id: string; label: string; detail: string; href: string }[] }) {
  return (
    <AdminSection title={title}>
      <Card>
        {rows.length === 0 ? <p className="p-4 text-sm text-muted">Nada encontrado.</p> : (
          <ul className="divide-y divide-border">
            {rows.map((r) => (
              <li key={r.id}><Link href={r.href} className="flex flex-wrap justify-between gap-2 px-4 py-2 text-sm hover:bg-surface-2"><span>{r.label}</span><span className="break-all text-muted">{r.detail}</span></Link></li>
            ))}
          </ul>
        )}
      </Card>
    </AdminSection>
  );
}
