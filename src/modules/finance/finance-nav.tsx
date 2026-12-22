import Link from "next/link";
import { cn } from "@/lib/utils";
import { reconciliationEnabled } from "@/lib/finance/flags";

const ITEMS = [
  { key: "visao", label: "Visão geral", href: "/financeiro" },
  { key: "honorarios", label: "Honorários", href: "/financeiro/honorarios" },
  { key: "resolver", label: "A resolver", href: "/financeiro/resolver" },
  { key: "assistente", label: "Assistente BPO", href: "/financeiro/assistente" },
  { key: "contabil", label: "Contabilidade", href: "/financeiro/contabil" },
  { key: "fechamento", label: "Fechamento", href: "/financeiro/fechamento" },
  { key: "terceiros", label: "Dinheiro de terceiros", href: "/financeiro/terceiros" },
  { key: "resultado", label: "Resultado por centro de custo", href: "/financeiro/resultado" },
  { key: "anual", label: "Fluxo anual", href: "/financeiro/anual" },
  { key: "conciliacao", label: "Conciliação", href: "/financeiro/conciliacao" },
  { key: "faturas", label: "Faturas", href: "/financeiro/faturas" },
  { key: "lancamentos", label: "Lançamentos", href: "/financeiro/lancamentos" },
  { key: "cadastros", label: "Cadastros", href: "/financeiro/cadastros" },
] as const;

export function FinanceNav({ current }: { current: (typeof ITEMS)[number]["key"] }) {
  return (
    <nav aria-label="Financeiro" className="mb-4 flex gap-1 overflow-x-auto border-b border-border md:flex-wrap">
      {ITEMS.filter((t) => t.key !== "conciliacao" || reconciliationEnabled()).map((t) => (
        <Link
          key={t.key}
          href={t.href}
          aria-current={t.key === current ? "page" : undefined}
          className={cn("-mb-px whitespace-nowrap border-b-2 px-3 py-2 text-sm transition-colors", t.key === current ? "border-primary font-medium text-fg" : "border-transparent text-muted hover:text-fg")}
        >
          {t.label}
        </Link>
      ))}
    </nav>
  );
}
