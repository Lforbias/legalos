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
  KeyRound,
  Plug,
  Zap,
  Globe,
  LayoutDashboard,
  Archive,
  Inbox,
  FileSignature,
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
  lobby: { name: "Meu Escritório", color: "#FF3B4E", icon: Home, summary: "Visão geral do escritório e atalhos rápidos." },
  juridico: { name: "Jurídico", color: "#6366f1", icon: Scale, summary: "Seu dia de trabalho: tarefas, prazos, agenda, processos, alertas, documentos e cálculos." },
  atendimento: { name: "WhatsApp", color: "#10b981", icon: HeadphonesIcon, summary: "Conversas, clientes e copiloto de atendimento." },
  comercial: { name: "Comercial", color: "#f59e0b", icon: TrendingUp, summary: "CRM, leads e funil de conversão." },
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
};

export const EVOLUTION_NAV: EvolutionNavItem[] = [
  // Minha Mesa foi fundida ao Jurídico: Agenda e Área de Trabalho ficam nele (o departamento "mesa" deixou de existir).
  { key: "evo-mesa-agenda", department: "juridico", label: "Agenda", href: "/agenda", icon: CalendarClock, permissionAny: ["deadlines:read", "tasks:read"] },
  { key: "evo-mesa-workspace", department: "juridico", label: "Área de Trabalho", href: "/area-de-trabalho", icon: FolderOpen, permission: "clients:read" },

  // Jurídico
  { key: "evo-juridico", department: "juridico", label: "Jurídico", href: "/escritorio/juridico", icon: Scale },
  { key: "evo-juridico-processos", department: "juridico", label: "Processos", href: "/processos", icon: FolderOpen, permission: "cases:read" },
  { key: "evo-juridico-prazos", department: "juridico", label: "Prazos", href: "/prazos", icon: Hourglass, permission: "deadlines:read" },
  { key: "evo-juridico-documentos", department: "juridico", label: "Documentos", href: "/documentos", icon: FileText, permission: "documents:read" },
  { key: "evo-juridico-assinaturas", department: "juridico", label: "Assinaturas", href: "/assinaturas", icon: FileSignature, permission: "documents:read" },
  { key: "evo-juridico-calculos", department: "juridico", label: "Cálculos", href: "/calculos", icon: Calculator, permission: "cases:read" },
  { key: "evo-juridico-ia", department: "juridico", label: "Inteligência artificial", href: "/ia", icon: Bot, permission: "ai:use" },

  { key: "evo-juridico-alertas", department: "juridico", label: "Central de alertas", href: "/alertas", icon: ShieldCheck },
  { key: "evo-juridico-entrada-legalmail", department: "juridico", label: "Caixa de entrada", href: "/caixa-de-entrada/entrada", icon: Inbox, permission: "cases:read" },
  { key: "evo-juridico-acervo", department: "juridico", label: "Acervo judicial", href: "/caixa-de-entrada/arquivo", icon: Archive, permission: "cases:read" },
  { key: "evo-juridico-publicacoes", department: "juridico", label: "Central Judicial", href: "/escritorio/juridico/publicacoes", icon: Newspaper, permission: "cases:read" },
  { key: "evo-juridico-fontes", department: "juridico", label: "Fontes e conexões", href: "/escritorio/juridico/fontes", icon: Globe, permission: "integrations:manage" },
  { key: "evo-juridico-clientes-informados", department: "juridico", label: "Clientes informados", href: "/escritorio/juridico/clientes-informados", icon: MessageCircleHeart, permission: "cases:read" },

  // Atendimento
  { key: "evo-atendimento", department: "atendimento", label: "WhatsApp", href: "/escritorio/atendimento", icon: HeadphonesIcon },
  { key: "evo-atendimento-conversas", department: "atendimento", label: "Conversas", href: "/atendimento", icon: MessageCircle, permission: "whatsapp:read" },
  { key: "evo-atendimento-clientes", department: "atendimento", label: "Clientes", href: "/clientes", icon: Users, permission: "clients:read" },
  { key: "evo-atendimento-copiloto", department: "atendimento", label: "Copiloto", href: "/copiloto", icon: Bot, permission: "ai:use" },
  { key: "evo-atendimento-config", department: "atendimento", label: "Configurar o Chat", href: "/atendimento/configuracoes", icon: Settings2, permission: "whatsapp:manage" },

  // Comercial
  { key: "evo-comercial", department: "comercial", label: "Comercial", href: "/escritorio/comercial", icon: TrendingUp },
  { key: "evo-comercial-crm", department: "comercial", label: "CRM / Leads", href: "/crm", icon: Briefcase, permission: "crm:read" },
  { key: "evo-comercial-portal", department: "comercial", label: "Mensagens do portal", href: "/portal-equipe", icon: Globe, permission: "clients:read" },

  // Financeiro
  { key: "evo-financeiro", department: "financeiro", label: "Financeiro & Contábil", href: "/escritorio/financeiro", icon: Wallet },
  { key: "evo-financeiro-assistente", department: "financeiro", label: "Assistente BPO", href: "/financeiro/assistente", icon: Bot, permission: "finance:read" },
  { key: "evo-financeiro-contabil", department: "financeiro", label: "Contabilidade", href: "/financeiro/contabil", icon: Calculator, permission: "finance:read" },
  { key: "evo-financeiro-fechamento", department: "financeiro", label: "Fechamento do mês", href: "/financeiro/fechamento", icon: Archive, permission: "finance:read" },
  { key: "evo-financeiro-honorarios", department: "financeiro", label: "Honorários", href: "/financeiro/honorarios", icon: Scale, permission: "finance:read" },
  { key: "evo-financeiro-terceiros", department: "financeiro", label: "Dinheiro de terceiros", href: "/financeiro/terceiros", icon: ShieldCheck, permission: "finance:read" },
  { key: "evo-financeiro-lancamentos", department: "financeiro", label: "Lançamentos", href: "/financeiro", icon: Wallet, permission: "finance:read" },

  // Administração
  { key: "evo-administracao", department: "administracao", label: "Administração & Gestão", href: "/escritorio/administracao", icon: Settings2 },
  { key: "evo-admin-indicadores", department: "administracao", label: "Indicadores", href: "/indicadores", icon: BarChart3 },
  { key: "evo-admin-equipe", department: "administracao", label: "Equipe", href: "/equipe", icon: UserSquare2, permission: "productivity:read" },
  { key: "evo-admin-certificados", department: "administracao", label: "Certificados digitais", href: "/certificados", icon: KeyRound, permission: "certificates:manage" },
  { key: "evo-admin-integracoes", department: "administracao", label: "Integrações", href: "/integracoes", icon: Plug, permission: "integrations:manage" },
  { key: "evo-admin-automacoes", department: "administracao", label: "Automações", href: "/automacoes", icon: Zap, permission: "workflows:manage" },
  { key: "evo-admin-config", department: "administracao", label: "Configurações", href: "/configuracoes", icon: LayoutDashboard },
  { key: "evo-admin-reports", department: "administracao", label: "Relatórios e BI", href: "/relatorios", icon: BarChart3, permission: "reports:read" },
];

export function departmentItems(dept: Department) {
  return EVOLUTION_NAV.filter((n) => n.department === dept && n.key !== `evo-${dept}`);
}
