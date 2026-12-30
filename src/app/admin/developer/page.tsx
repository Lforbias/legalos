import type { Metadata } from "next";
import Link from "next/link";
import { PageHeader } from "@/components/layout/page-header";
import { requirePlatform } from "@/server/platform";
import { Api } from "./_components/api";
import { Comunicados } from "./_components/comunicados";
import { Erros } from "./_components/erros";
import { Novidades } from "./_components/novidades";
import { Saude } from "./_components/saude";
import { Testes } from "./_components/testes";

export const metadata: Metadata = { title: "Administração — developer" };
export const dynamic = "force-dynamic";

const TABS = [
  { key: "saude", label: "Saúde e rotinas" },
  { key: "api", label: "API, chaves e webhooks" },
  { key: "erros", label: "Auditoria e erros" },
  { key: "testes", label: "Integrações e interruptores" },
  { key: "comunicados", label: "Comunicados" },
  { key: "novidades", label: "Novidades e andamento" },
] as const;

export default async function DeveloperPage({ searchParams }: { searchParams: Promise<{ aba?: string }> }) {
  const { pc } = await requirePlatform();
  const sp = await searchParams;
  const tab = TABS.find((t) => t.key === sp.aba)?.key ?? "saude";
  return (
    <div>
      <PageHeader title="Painel do developer" description="Visão técnica da plataforma, só para o dono. Mostra estados, contagens e mensagens técnicas curtas — nunca conteúdo dos escritórios, chaves ou segredos." />
      <nav aria-label="Seções do painel" className="mb-6 flex gap-1 overflow-x-auto border-b border-border">
        {TABS.map((t) => (
          <Link key={t.key} href={`/admin/developer?aba=${t.key}`} aria-current={tab === t.key ? "page" : undefined} className={`whitespace-nowrap border-b-2 px-3 py-2 text-sm ${tab === t.key ? "border-primary font-medium text-fg" : "border-transparent text-muted hover:text-fg"}`}>{t.label}</Link>
        ))}
      </nav>
      <div className="space-y-6">
        {tab === "saude" ? <Saude pc={pc} /> : null}
        {tab === "api" ? <Api pc={pc} /> : null}
        {tab === "erros" ? <Erros pc={pc} /> : null}
        {tab === "testes" ? <Testes pc={pc} /> : null}
        {tab === "comunicados" ? <Comunicados pc={pc} /> : null}
        {tab === "novidades" ? <Novidades /> : null}
      </div>
    </div>
  );
}
