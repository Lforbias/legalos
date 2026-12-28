import type { Metadata } from "next";
import Link from "next/link";
import { ArrowRight, BotMessageSquare, Scale, Sparkles } from "lucide-react";
import { AccessDenied } from "@/components/layout/access-denied";
import { PageHeader } from "@/components/layout/page-header";
import { can } from "@/server/context";
import { requireTenant } from "@/server/session";

export const metadata: Metadata = { title: "Assistente" };

/** Entrada única dos três assistentes: cada um continua na sua tela, com a sua permissão. Nada é ligado daqui. */
export default async function AssistantPage({ searchParams }: { searchParams: Promise<{ de?: string }> }) {
  const { ctx } = await requireTenant();
  const de = String((await searchParams).de ?? "");
  const caseId = /^\/processos\/([0-9a-f-]{36})(\/|$)/i.exec(de)?.[1];
  const area = de.startsWith("/atendimento") || de.startsWith("/copiloto") || de === "/escritorio/atendimento" ? "atendimento"
    : de.startsWith("/financeiro") || de === "/escritorio/financeiro" ? "contas"
    : "processo";
  const options = [
    can(ctx, "ai:use") ? { area: "processo", icon: Scale, href: caseId ? `/ia?processo=${caseId}` : "/ia", title: caseId ? "Perguntar sobre este processo" : "Perguntar sobre um processo", text: "Respostas só com o que você já pode ver, sempre com fontes." } : null,
    can(ctx, "ai:use") ? { area: "atendimento", icon: Sparkles, href: "/copiloto", title: "Resumir um atendimento", text: "Cole a conversa e receba resumo, tarefas e documentos em rascunho." } : null,
    can(ctx, "finance:read") ? { area: "contas", icon: BotMessageSquare, href: "/financeiro/assistente", title: "Organizar as contas", text: "Confere o extrato, aponta atrasos e avisa do caixa. Nada é lançado sem a sua decisão." } : null,
  ].filter((o) => o !== null);
  if (!options.length) return <AccessDenied />;
  // o que combina com a tela de onde a pessoa veio aparece primeiro
  options.sort((a, b) => Number(b.area === area) - Number(a.area === area));
  return (
    <div className="mx-auto max-w-3xl">
      <PageHeader title="Assistente" description="Um lugar só para pedir ajuda. Escolha o que você quer fazer." />
      <ul className="space-y-3">
        {options.map((o) => (
          <li key={o.area}>
            <Link href={o.href} aria-label={o.title} className="group flex items-center gap-4 rounded-2xl border border-border bg-surface p-4 transition hover:border-primary/40">
              <o.icon className="h-5 w-5 shrink-0 text-muted" aria-hidden />
              <span className="min-w-0">
                <span className="block text-sm font-semibold">{o.title}</span>
                <span className="block text-[13px] text-muted">{o.text}</span>
              </span>
              <ArrowRight className="ml-auto h-4 w-4 shrink-0 text-muted group-hover:text-primary" aria-hidden />
            </Link>
          </li>
        ))}
      </ul>
    </div>
  );
}
