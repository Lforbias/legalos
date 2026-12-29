import type { LucideIcon } from "lucide-react";
import {
  MessageCircleHeart,
  Scale,
  ShieldCheck,
  HeadphonesIcon,
  TrendingUp,
  Wallet,
  Settings2,
  Home,
  CalendarClock,
  FolderOpen,
  Hourglass,
  FileText,
  Newspaper,
  Calculator,
  MessageCircle,
  Users,
  Bot,
  Briefcase,
  BarChart3,
  UserSquare2,
  Plug,
  Zap,
  Globe,
  Archive,
  Inbox,
  FileSignature,
  CheckSquare,
  Monitor,
  TriangleAlert,
  Gauge,
  FileChartColumn,
  Sparkles,
  SlidersHorizontal,
  MessagesSquare,
  BotMessageSquare,
  BookOpen,
  CalendarCheck,
  HandCoins,
  ArrowLeftRight,
  Settings,
  ChartPie,
  LineChart,
  ClipboardList,
} from "lucide-react";
import type { PermissionKey } from "@/lib/permissions/catalog";

export type Department =
  | "lobby"
  | "juridico"
  | "atendimento"
  | "comercial"
  | "financeiro"
  | "administracao";

export const DEPARTMENTS: Record<Department, { name: string; color: string; icon: LucideIcon; summary: string }> = {
  lobby: { name: "Início", color: "#FF3B4E", icon: Home, summary: "Visão geral do escritório e atalhos rápidos." },
  juridico: { name: "Jurídico", color: "#6366f1", icon: Scale, summary: "Seu dia de trabalho: processos, prazos, intimações, documentos e cálculos." },
  atendimento: { name: "WhatsApp", color: "#10b981", icon: HeadphonesIcon, summary: "Conversas e copiloto de atendimento." },
  comercial: { name: "Comercial", color: "#f59e0b", icon: TrendingUp, summary: "CRM, oportunidades e funil de conversão." },
  financeiro: { name: "Financeiro & Contábil", color: "#8b5cf6", icon: Wallet, summary: "Lançamentos, faturas e fluxo de caixa." },
  administracao: { name: "Administração & Gestão", color: "#64748b", icon: Settings2, summary: "Indicadores, equipe, integrações e configurações." },
};

export type EvolutionNavItem = {
  key: string;
  department: Department;
  label: string;
  href: string;
  icon: LucideIcon;
  permission?: PermissionKey;
  permissionAny?: PermissionKey[];
  /** Fica no alto do menu, fora dos departamentos. */
  top?: boolean;
  /** Fora do menu (chega-se por aba, sino ou menu da foto), mas continua na busca e marca o departamento. */
  hidden?: boolean;
};

/** Os três assistentes entram por um botão só ("Assistente"), marcado em qualquer um deles. */
export const ASSISTANT_HREF = "/assistente";
export const ASSISTANT_PATHS = [ASSISTANT_HREF, "/ia", "/copiloto", "/financeiro/assistente"];

export const EVOLUTION_NAV: EvolutionNavItem[] = [
  // No alto do menu, abaixo de Início.
  { key: "evo-mesa-agenda", department: "lobby", top: true, label: "Agenda", href: "/agenda", icon: CalendarClock, permissionAny: ["deadlines:read", "tasks:read"] },
  { key: "evo-clientes", department: "lobby", top: true, label: "Clientes", href: "/clientes", icon: Users, permission: "clients:read" },
  { key: "evo-meu-financeiro", department: "lobby", top: true, label: "Meu financeiro", href: "/meu-financeiro", icon: Wallet },

  // Jurídico
  { key: "evo-juridico", department: "juridico", label: "Jurídico", href: "/escritorio/juridico", icon: Scale },
  { key: "evo-juridico-processos", department: "juridico", label: "Processos", href: "/processos", icon: FolderOpen, permission: "cases:read" },
  { key: "evo-juridico-prazos", department: "juridico", label: "Prazos", href: "/prazos", icon: Hourglass, permission: "deadlines:read" },
  // Entrada, Publicações, Acervo judicial e Clientes informados são abas desta tela.
  { key: "evo-juridico-publicacoes", department: "juridico", label: "Intimações", href: "/escritorio/juridico/publicacoes", icon: Newspaper, permission: "cases:read" },
  // Assinaturas é aba de Documentos.
  { key: "evo-juridico-documentos", department: "juridico", label: "Documentos", href: "/documentos", icon: FileText, permission: "documents:read" },
  { key: "evo-juridico-calculos", department: "juridico", label: "Cálculos", href: "/calculos", icon: Calculator, permission: "cases:read" },
  { key: "evo-juridico-ia", department: "juridico", label: "Assistente", href: "/ia", icon: Bot, permission: "ai:use", hidden: true },

  { key: "evo-juridico-tarefas", department: "juridico", hidden: true, label: "Tarefas", href: "/tarefas", icon: CheckSquare, permission: "tasks:read" },
  { key: "evo-juridico-assinaturas", department: "juridico", hidden: true, label: "Assinaturas", href: "/assinaturas", icon: FileSignature, permission: "documents:read" },
  { key: "evo-juridico-alertas", department: "juridico", hidden: true, label: "Central de alertas", href: "/alertas", icon: TriangleAlert },
  { key: "evo-juridico-entrada-legalmail", department: "juridico", hidden: true, label: "Caixa de entrada", href: "/caixa-de-entrada/entrada", icon: Inbox, permission: "cases:read" },
  { key: "evo-juridico-acervo", department: "juridico", hidden: true, label: "Acervo judicial", href: "/caixa-de-entrada/arquivo", icon: Archive, permission: "cases:read" },
  { key: "evo-juridico-clientes-informados", department: "juridico", hidden: true, label: "Clientes informados", href: "/escritorio/juridico/clientes-informados", icon: MessageCircleHeart, permission: "cases:read" },
  { key: "evo-mesa-workspace", department: "juridico", hidden: true, label: "Pastas dos clientes", href: "/area-de-trabalho", icon: Monitor, permission: "clients:read" },

  // Atendimento
  { key: "evo-atendimento", department: "atendimento", label: "WhatsApp", href: "/escritorio/atendimento", icon: HeadphonesIcon },
  { key: "evo-atendimento-conversas", department: "atendimento", label: "Conversas", href: "/atendimento", icon: MessageCircle, permission: "whatsapp:read" },
  { key: "evo-atendimento-gestor", department: "atendimento", label: "Gestor diário", href: "/atendimento/gestor", icon: ClipboardList, permission: "whatsapp:read" },
  { key: "evo-atendimento-painel", department: "atendimento", label: "Painel", href: "/atendimento/painel", icon: Gauge, permission: "whatsapp:manage" },
  { key: "evo-atendimento-relatorios", department: "atendimento", label: "Relatórios", href: "/atendimento/relatorios", icon: FileChartColumn, permission: "whatsapp:manage" },
  { key: "evo-atendimento-copiloto", department: "atendimento", label: "Copiloto", href: "/copiloto", icon: Sparkles, permission: "ai:use", hidden: true },
  { key: "evo-atendimento-config", department: "atendimento", label: "Configurar o WhatsApp", href: "/atendimento/configuracoes", icon: SlidersHorizontal, permission: "whatsapp:manage" },

  // Comercial
  { key: "evo-comercial", department: "comercial", label: "Comercial", href: "/escritorio/comercial", icon: TrendingUp },
  { key: "evo-comercial-crm", department: "comercial", label: "CRM / Oportunidades", href: "/crm", icon: Briefcase, permission: "crm:read" },
  { key: "evo-comercial-portal", department: "comercial", label: "Mensagens do portal", href: "/portal-equipe", icon: MessagesSquare, permission: "clients:read" },

  // Financeiro
  { key: "evo-financeiro", department: "financeiro", label: "Financeiro & Contábil", href: "/financeiro", icon: Wallet },
  { key: "evo-financeiro-assistente", department: "financeiro", label: "Assistente financeiro", href: "/financeiro/assistente", icon: BotMessageSquare, permission: "finance:read", hidden: true },
  { key: "evo-financeiro-contabil", department: "financeiro", label: "Contabilidade", href: "/financeiro/contabil", icon: BookOpen, permission: "finance:read", hidden: true },
  { key: "evo-financeiro-fechamento", department: "financeiro", label: "Fechamento do mês", href: "/financeiro/fechamento", icon: CalendarCheck, permission: "finance:read" },
  { key: "evo-financeiro-honorarios", department: "financeiro", label: "Honorários", href: "/financeiro/honorarios", icon: HandCoins, permission: "finance:read" },
  { key: "evo-financeiro-terceiros", department: "financeiro", label: "Dinheiro de terceiros", href: "/financeiro/terceiros", icon: ShieldCheck, permission: "finance:read", hidden: true },
  { key: "evo-financeiro-lancamentos", department: "financeiro", label: "Lançamentos", href: "/financeiro/lancamentos", icon: ArrowLeftRight, permission: "finance:read" },
  { key: "evo-financeiro-fluxo", department: "financeiro", label: "Fluxo de caixa", href: "/financeiro/fluxo-de-caixa", icon: LineChart, permission: "finance:read" },

  // Administração
  { key: "evo-administracao", department: "administracao", label: "Administração & Gestão", href: "/escritorio/administracao", icon: Settings2 },
  { key: "evo-admin-indicadores", department: "administracao", label: "Indicadores", href: "/indicadores", icon: BarChart3 },
  { key: "evo-admin-equipe", department: "administracao", label: "Equipe e horas", href: "/equipe", icon: UserSquare2, permission: "productivity:read" },
  // quem não vê a produtividade também registra as próprias horas (o layout esconde este item de quem já tem "Equipe e horas")
  { key: "evo-admin-horas", department: "administracao", label: "Minhas horas", href: "/equipe", icon: UserSquare2, permission: "tasks:write" },
  { key: "evo-juridico-fontes", department: "administracao", label: "Fontes e conexões", href: "/escritorio/juridico/fontes", icon: Globe, permission: "integrations:manage" },
  { key: "evo-admin-integracoes", department: "administracao", label: "Integrações", href: "/integracoes", icon: Plug, permission: "integrations:manage" },
  { key: "evo-admin-automacoes", department: "administracao", label: "Automações", href: "/automacoes", icon: Zap, permission: "workflows:manage" },
  { key: "evo-admin-config", department: "administracao", label: "Configurações", href: "/configuracoes", icon: Settings },
  { key: "evo-admin-reports", department: "administracao", label: "Relatórios e BI", href: "/relatorios", icon: ChartPie, permission: "reports:read" },
];

/** O departamento só aparece para quem pode abrir ao menos uma tela dele. */
export function canOpenDepartment(dept: Department, allowed: (item: EvolutionNavItem) => boolean): boolean {
  return departmentItems(dept).some(allowed);
}

/** Itens do menu de um departamento, sem a visão geral e sem o que virou aba. */
export function departmentItems(dept: Department) {
  return EVOLUTION_NAV.filter((n) => n.department === dept && n.key !== `evo-${dept}` && !n.hidden && !n.top);
}

/** Telas fora do menu marcam o item de onde se chega a elas. */
const ALIASES: [string, string][] = [
  ["/gestao", "/agenda"],
  ["/tarefas", "/agenda"],
  ["/partes", "/processos"],
  ["/assinaturas", "/documentos"],
  ["/caixa-de-entrada", "/escritorio/juridico/publicacoes"],
  ["/escritorio/juridico/clientes-informados", "/escritorio/juridico/publicacoes"],
];

export function navAlias(pathname: string): string {
  return ALIASES.find(([from]) => pathname === from || pathname.startsWith(`${from}/`))?.[1] ?? pathname;
}

/**
 * Departamento de um endereço. Vale o item de endereço mais específico; havendo mais de um menu
 * para ele, fica o departamento em que a pessoa estava (`preferred`).
 */
export function departmentOfPath(path: string, preferred?: Department | null): Department | null {
  const pathname = navAlias(path);
  if (pathname === "/escritorio") return "lobby";
  if (pathname === "/ajuda" || pathname === "/prototipos") return "administracao";
  const found = EVOLUTION_NAV.filter(({ href }) => pathname === href || pathname.startsWith(`${href}/`));
  const longest = Math.max(0, ...found.map((item) => item.href.length));
  const matches = found.filter((item) => item.href.length === longest);
  return (matches.find((item) => item.department === preferred) ?? matches[0])?.department ?? null;
}
