"use client";

import { BarChart3, Building2, CheckSquare, Code2, Gift, HardDrive, HeartPulse, LayoutGrid, type LucideIcon, MessageSquare, Newspaper, Rocket, ScrollText, Tag, Users } from "lucide-react";
import Link from "next/link";
import { usePathname } from "next/navigation";

const HOME = { href: "/admin", label: "Visão geral", icon: LayoutGrid };

const GROUPS = [
  {
    label: "Clientes",
    links: [
      { href: "/admin/escritorios", label: "Escritórios", icon: Building2 },
      { href: "/admin/usuarios", label: "Usuários", icon: Users },
      { href: "/admin/onboarding", label: "Ativação Welcome", icon: Rocket },
    ],
  },
  {
    label: "Receita",
    links: [
      { href: "/admin/comercial", label: "Comercial", icon: BarChart3 },
      { href: "/admin/planos", label: "Planos e preços", icon: Tag },
      { href: "/admin/codigos", label: "Códigos-presente", icon: Gift },
    ],
  },
  {
    label: "Conteúdo e suporte",
    links: [
      { href: "/admin/aprovacoes", label: "Aprovações", icon: CheckSquare },
      { href: "/admin/reportes", label: "Reportes", icon: MessageSquare },
      { href: "/admin/conteudo", label: "Conteúdo e audiência", icon: Newspaper },
    ],
  },
  {
    label: "Sistema",
    links: [
      { href: "/admin/saude", label: "Saúde e integrações", icon: HeartPulse },
      { href: "/admin/box", label: "Box Lab C", icon: HardDrive },
      { href: "/admin/auditoria", label: "Auditoria", icon: ScrollText },
      { href: "/admin/developer", label: "Developer", icon: Code2 },
    ],
  },
];

const isActive = (pathname: string, href: string) => (href === HOME.href ? pathname === href : pathname === href || pathname.startsWith(`${href}/`));

function NavLink({ href, label, icon: Icon, pathname }: { href: string; label: string; icon: LucideIcon; pathname: string }) {
  const active = isActive(pathname, href);
  return (
    <Link href={href} aria-current={active ? "page" : undefined} className={`flex items-center gap-2.5 rounded-lg px-3 py-2 text-sm ${active ? "bg-fg font-medium text-bg" : "text-muted hover:bg-surface-2 hover:text-fg"}`}>
      <Icon className="h-4 w-4 shrink-0" aria-hidden />
      {label}
    </Link>
  );
}

function NavList({ pathname }: { pathname: string }) {
  return (
    <div className="space-y-4">
      <NavLink {...HOME} pathname={pathname} />
      {GROUPS.map((group, i) => (
        <div key={group.label}>
          <p id={`admin-nav-${i}`} className="admin-eyebrow mb-1 px-3">{group.label}</p>
          <ul aria-labelledby={`admin-nav-${i}`}>
            {group.links.map((link) => (
              <li key={link.href}>
                <NavLink {...link} pathname={pathname} />
              </li>
            ))}
          </ul>
        </div>
      ))}
    </div>
  );
}

const currentLabel = (pathname: string) => [HOME, ...GROUPS.flatMap((g) => g.links)].find((l) => isActive(pathname, l.href))?.label ?? "Administração";

/** Caminho no topo da página. */
export function AdminCrumb() {
  const pathname = usePathname();
  return (
    <p className="min-w-0 truncate text-sm text-muted">
      <span className="hidden sm:inline">Administração da plataforma</span>
      <span aria-hidden className="hidden sm:inline"> / </span>
      <span className="font-semibold text-fg">{currentLabel(pathname)}</span>
    </p>
  );
}

/** Menu lateral da administração. No celular vira um botão que abre a lista; a chave por rota fecha o menu ao navegar. */
export function AdminNav() {
  const pathname = usePathname();
  return (
    <nav aria-label="Administração" className="min-w-0">
      <details key={pathname} className="rounded-lg border border-border bg-surface lg:hidden">
        <summary className="cursor-pointer select-none px-3 py-3 text-sm">
          <span className="text-muted">Menu: </span>
          <span className="font-medium">{currentLabel(pathname)}</span>
        </summary>
        <div className="border-t border-border p-2">
          <NavList pathname={pathname} />
        </div>
      </details>
      <div className="hidden lg:block">
        <NavList pathname={pathname} />
      </div>
    </nav>
  );
}
