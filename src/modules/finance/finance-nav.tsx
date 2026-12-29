import Link from "next/link";
import { ChevronDown } from "lucide-react";
import { cn } from "@/lib/utils";
import { reconciliationEnabled } from "@/lib/finance/flags";
import { can } from "@/server/context";
import { requireTenant } from "@/server/session";
import { ScrollToCurrentTab } from "./finance-nav-scroll";

/** As telas do dia a dia ficam à mostra; o resto entra em "Mais". */
const MORE = [
  { key: "lancamentos", label: "Todos os lançamentos", href: "/financeiro/lancamentos" },
  { key: "solicitacoes", label: "Solicitações", href: "/financeiro/solicitacoes" },
  { key: "parado", label: "Dinheiro parado", href: "/financeiro/parado" },
  { key: "acerto", label: "Acerto de alvará", href: "/financeiro/acerto" },
  { key: "honorarios", label: "Honorários", href: "/financeiro/honorarios" },
  { key: "faturas", label: "Faturas", href: "/financeiro/faturas" },
  { key: "exito", label: "Contratos de êxito", href: "/financeiro/exito" },
  { key: "cobranca", label: "Cobrança Pix/boleto", href: "/financeiro/cobranca" },
  { key: "resolver", label: "A resolver", href: "/financeiro/resolver" },
  { key: "conciliacao", label: "Conciliação", href: "/financeiro/conciliacao" },
  { key: "acerto-financeiro", label: "Acerto financeiro", href: "/financeiro/acerto-financeiro" },
  { key: "terceiros", label: "Dinheiro de terceiros", href: "/financeiro/terceiros" },
  { key: "projecao", label: "Projeção", href: "/financeiro/projecao" },
  { key: "anual", label: "Fluxo anual", href: "/financeiro/anual" },
  { key: "contabil", label: "Contabilidade", href: "/financeiro/contabil" },
  { key: "resultado", label: "Resultado por centro de custo", href: "/financeiro/resultado" },
  { key: "assistente", label: "Assistente financeiro", href: "/financeiro/assistente" },
  { key: "cadastros", label: "Cadastros", href: "/financeiro/cadastros" },
] as const;

type Key = (typeof MORE)[number]["key"] | "visao" | "fechamento" | "fluxo";

const tab = (active: boolean) => cn("-mb-px whitespace-nowrap border-b-2 px-3 py-2 text-sm transition-colors", active ? "border-primary font-medium text-fg" : "border-transparent text-muted hover:text-fg");

export async function FinanceNav({ current, tipo }: { current: Key; tipo?: string }) {
  const receber = current === "lancamentos" && tipo === "receber";
  const pagar = current === "lancamentos" && tipo === "pagar";
  const items = [
    { label: "Resumo", href: "/financeiro", active: current === "visao" },
    { label: "A receber", href: "/financeiro/lancamentos?tipo=receber", active: receber },
    { label: "A pagar", href: "/financeiro/lancamentos?tipo=pagar", active: pagar },
    { label: "Fechamento", href: "/financeiro/fechamento", active: current === "fechamento" },
    { label: "Fluxo de caixa", href: "/financeiro/fluxo-de-caixa", active: current === "fluxo" },
  ];
  const { ctx } = await requireTenant();
  // Cobrança é só de quem administra o financeiro (a própria tela também confere)
  const more = MORE.filter((t) => (t.key !== "conciliacao" || reconciliationEnabled()) && (t.key !== "cobranca" || can(ctx, "finance:manage")));
  const inMore = receber || pagar ? undefined : more.find((t) => t.key === current);
  return (
    <nav aria-label="Financeiro" className="mb-4 flex flex-wrap gap-1 border-b border-border">
      {items.map((t) => (
        <Link key={t.href} href={t.href} aria-current={t.active ? "page" : undefined} className={tab(t.active)}>{t.label}</Link>
      ))}
      <details key={current} className="group sm:relative">
        <summary className={cn(tab(Boolean(inMore)), "flex cursor-pointer list-none items-center gap-1 [&::-webkit-details-marker]:hidden")}>
          {inMore ? `Mais: ${inMore.label}` : "Mais"} <ChevronDown className="h-3.5 w-3.5 transition-transform group-open:rotate-180" aria-hidden />
        </summary>
        <div className="z-30 mt-1 max-h-[65vh] w-64 max-w-[calc(100vw-2rem)] overflow-y-auto rounded-xl border border-border bg-surface p-1.5 shadow-xl sm:absolute sm:left-0 sm:top-full">
          {more.map((t) => (
            <Link key={t.key} href={t.href} aria-current={t.key === inMore?.key ? "page" : undefined} className="block rounded-lg px-3 py-2 text-sm hover:bg-surface-2 aria-[current=page]:bg-surface-2 aria-[current=page]:font-medium">{t.label}</Link>
          ))}
        </div>
      </details>
      <ScrollToCurrentTab />
    </nav>
  );
}
