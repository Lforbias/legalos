"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { PanelLeftClose, PanelLeftOpen, ChevronDown, LayoutDashboard, MessagesSquare, X, Bot } from "lucide-react";
import * as React from "react";
import { ASSISTANT_HREF, ASSISTANT_PATHS, canOpenDepartment, DEPARTMENTS, departmentItems, departmentOfPath as deptOfPath, EVOLUTION_NAV, navAlias, type Department } from "@/config/evolution-navigation";
import { NAV_ITEMS } from "@/config/navigation";
import { useLocalStorageValue } from "@/lib/hooks/use-local-storage";
import { cn } from "@/lib/utils";
import { Brand } from "@/components/layout/brand";
import { LinkPending } from "@/components/layout/link-pending";
import { ModalDialog } from "@/components/ui/modal-dialog";

export function EvolutionSidebar({
  visibleKeys,
  menuKeys,
  chatBadge,
  coworkBadge = 0,
  mobileOpen,
  onCloseMobile,
}: {
  visibleKeys: string[];
  menuKeys: string[];
  chatBadge: number;
  coworkBadge?: number;
  mobileOpen: boolean;
  onCloseMobile: () => void;
}) {
  const pathname = usePathname();
  const itemPath = navAlias(pathname);
  const [stored, setStored] = useLocalStorageValue("lo-evo-sidebar", "open");
  const collapsed = stored === "collapsed";
  const toggle = () => setStored(collapsed ? "open" : "collapsed");
  const additionalItems = NAV_ITEMS.filter((item) => menuKeys.includes(item.key) &&
    ["help", "prototypes"].includes(item.key),
  );

  const [selection, setSelection] = React.useState<{ pathname: string; department: Department | null }>();
  // lembra o departamento da página anterior: Clientes está em dois menus e não deve trocar o que está aberto
  const [current, setCurrent] = React.useState(() => ({ pathname, department: deptOfPath(pathname) }));
  if (current.pathname !== pathname) {
    const preferred = (selection?.pathname === current.pathname ? selection.department : null) ?? current.department;
    setCurrent({ pathname, department: deptOfPath(pathname, preferred) });
  }
  const activeDept = current.pathname === pathname ? current.department : deptOfPath(pathname);
  const openDept = selection?.pathname === pathname ? selection.department : activeDept;
  React.useEffect(() => onCloseMobile(), [pathname, onCloseMobile]);
  // no computador o menu do celular some, mas o <dialog> modal travaria a página: fecha ao alargar
  React.useEffect(() => {
    const wide = window.matchMedia("(min-width: 768px)");
    const close = () => { if (wide.matches) onCloseMobile(); };
    wide.addEventListener("change", close);
    return () => wide.removeEventListener("change", close);
  }, [onCloseMobile]);

  // departamento sem nenhuma tela para este perfil não entra no menu
  const departments = (["juridico", "atendimento", "comercial", "financeiro", "administracao"] as Department[])
    .filter((dept) => canOpenDepartment(dept, (n) => visibleKeys.includes(n.key)));

  const deptNav = (isCollapsed: boolean) => (
    <nav aria-label="Navegação Evolution" className="lo-scroll-more min-h-0 flex-1 space-y-0.5 overflow-y-auto px-2 py-3 [@media(max-height:820px)]:space-y-0 [@media(max-height:820px)]:py-1 [@media(max-height:820px)]:[&_a]:h-8 [@media(max-height:820px)]:[&_button]:h-8">
      {/* Início */}
      <Link
        href="/escritorio"
        aria-current={pathname === "/escritorio" ? "page" : undefined}
        title={isCollapsed ? "Início" : undefined}
        className={cn(
          "group relative flex h-10 items-center gap-3 rounded-lg px-3 text-sm transition-colors",
          pathname === "/escritorio" ? "bg-ink font-medium text-on-ink" : "text-muted hover:bg-surface hover:text-fg",
          isCollapsed && "justify-center px-0",
        )}
      >
        {isCollapsed ? React.createElement(DEPARTMENTS.lobby.icon, { className: "h-[18px] w-[18px] shrink-0", "aria-hidden": true }) : null}
        {isCollapsed ? <span className="sr-only">Início</span> : <span className="truncate">Início</span>}
        <LinkPending className="absolute right-1.5" />
      </Link>

      {/* Agenda e Clientes: usados em qualquer área, ficam fora dos departamentos */}
      {EVOLUTION_NAV.filter((item) => item.top && visibleKeys.includes(item.key)).map((item) => {
        const active = itemPath === item.href || itemPath.startsWith(`${item.href}/`);
        return (
          <Link key={item.key} href={item.href} aria-current={active ? "page" : undefined} title={isCollapsed ? item.label : undefined}
            className={cn("relative flex h-10 items-center gap-3 rounded-lg px-3 text-sm transition-colors", active ? "bg-ink font-medium text-on-ink" : "text-muted hover:bg-surface hover:text-fg", isCollapsed && "justify-center px-0")}>
            {isCollapsed ? <item.icon className="h-[18px] w-[18px] shrink-0" aria-hidden /> : null}
            <span className={isCollapsed ? "sr-only" : "truncate"}>{item.label}</span>
            <LinkPending className="absolute right-1.5" />
          </Link>
        );
      })}

      {visibleKeys.includes("evo-juridico-ia") || visibleKeys.includes("evo-financeiro-assistente") ? (() => {
        const onAssistant = ASSISTANT_PATHS.some((p) => pathname === p || pathname.startsWith(`${p}/`));
        return (
          <Link
            // leva a tela de onde a pessoa veio, para o assistente oferecer primeiro o que faz sentido ali
            href={onAssistant ? ASSISTANT_HREF : `${ASSISTANT_HREF}?de=${encodeURIComponent(pathname)}`}
            aria-current={onAssistant ? "page" : undefined}
            title={isCollapsed ? "Assistente" : undefined}
            data-testid="nav-assistant"
            className={cn("relative flex h-10 items-center gap-3 rounded-lg px-3 text-sm transition-colors", onAssistant ? "bg-ink font-medium text-on-ink" : "text-muted hover:bg-surface hover:text-fg", isCollapsed && "justify-center px-0")}
          >
            {isCollapsed ? <Bot className="h-[18px] w-[18px] shrink-0" aria-hidden /> : null}
            <span className={isCollapsed ? "sr-only" : "truncate"}>Assistente</span>
            <LinkPending className="absolute right-1.5" />
          </Link>
        );
      })() : null}

      {menuKeys.includes("cowork") ? (
        <Link
          href="/cowork"
          aria-current={pathname === "/cowork" || pathname.startsWith("/cowork/") ? "page" : undefined}
          title={isCollapsed ? "Cowork" : undefined}
          data-testid="nav-cowork"
          className={cn(
            "group relative flex h-10 items-center gap-3 rounded-lg px-3 text-sm transition-colors",
            pathname === "/cowork" || pathname.startsWith("/cowork/") ? "bg-ink font-medium text-on-ink" : "text-muted hover:bg-surface hover:text-fg",
            isCollapsed && "justify-center px-0",
          )}
        >
          {isCollapsed ? <MessagesSquare className="h-[18px] w-[18px] shrink-0" aria-hidden /> : null}
          {isCollapsed ? <span className="sr-only">Cowork</span> : <span className="flex-1 truncate">Cowork</span>}
          {!isCollapsed && coworkBadge > 0 ? <span title={`${coworkBadge} mensagens não lidas`} className="rounded-full px-1.5 text-xs font-semibold tabular-nums text-primary" data-testid="nav-cowork-badge">{coworkBadge}</span> : null}
          <LinkPending className="absolute right-1.5" />
        </Link>
      ) : null}

      {!isCollapsed && <div className="!mt-4 [@media(max-height:820px)]:!mt-2 px-3 text-xs font-semibold uppercase tracking-wider text-muted">Departamentos</div>}

      {departments.map((dept) => {
        const info = DEPARTMENTS[dept];
        const isActive = activeDept === dept;
        const subs = [
          ...departmentItems(dept).filter((n) => visibleKeys.includes(n.key)),
          ...additionalItems.filter((item) => deptOfPath(item.href) === dept),
        ];
        const isOpen = !isCollapsed && openDept === dept;
        const overviewHref = EVOLUTION_NAV.find((n) => n.key === `evo-${dept}`)?.href ?? `/escritorio/${dept}`;
        const subActive = (href: string) => itemPath === href || (
          itemPath.startsWith(`${href}/`) &&
          !subs.some((other) => other.href.startsWith(`${href}/`) && (itemPath === other.href || itemPath.startsWith(`${other.href}/`)))
        );
        // Tela que não está no menu (ex.: Cadastros do financeiro) marca a "Visão geral" do departamento.
        const overviewActive = pathname === overviewHref || (deptOfPath(pathname) === dept && itemPath.startsWith(`${overviewHref}/`) && !subs.some((s) => subActive(s.href)));
        return (
          <div key={dept}>
            <button
              type="button"
              onClick={() => {
                if (isCollapsed) setStored("open");
                setSelection({ pathname, department: isOpen ? null : dept });
              }}
              title={isCollapsed ? info.name : undefined}
              aria-expanded={isOpen}
              className={cn(
                "group relative flex h-10 w-full items-center gap-3 rounded-lg px-3 text-sm transition-colors",
                isActive ? "bg-ink font-medium text-on-ink" : "text-muted hover:bg-surface hover:text-fg",
                isCollapsed && "justify-center px-0",
              )}
            >
              <span className="flex h-[18px] w-[18px] shrink-0 items-center justify-center">
                <span className="h-2.5 w-2.5 rounded-full" style={{ background: info.color }} aria-hidden />
              </span>
              {isCollapsed ? (
                <span className="sr-only">{info.name}{dept === "atendimento" && chatBadge > 0 ? `, ${chatBadge === 1 ? "1 mensagem não lida" : `${chatBadge} mensagens não lidas`}` : ""}</span>
              ) : (
                <>
                  <span className="flex-1 text-left leading-tight">{info.name}</span>
                  {dept === "atendimento" && chatBadge > 0 && (
                    <span title={`${chatBadge} mensagens não lidas`} className="rounded-full px-1.5 text-xs font-semibold tabular-nums text-primary">
                      <span aria-hidden="true">{chatBadge}</span>
                      <span className="sr-only">, {chatBadge === 1 ? "1 mensagem não lida" : `${chatBadge} mensagens não lidas`}</span>
                    </span>
                  )}
                  <ChevronDown aria-hidden className={cn("h-3.5 w-3.5 opacity-0 transition group-hover:opacity-100 group-focus-visible:opacity-100", isOpen && "rotate-180 opacity-100")} />
                </>
              )}
            </button>

            {isOpen && (
              <div className="ml-4 space-y-0.5 border-l border-border pl-2 pt-1">
                <Link
                  href={overviewHref}
                  aria-current={overviewActive ? "page" : undefined}
                  className={cn(
                    "relative flex h-9 items-center gap-3 rounded-lg px-3 text-[12px] transition-colors",
                    overviewActive ?"bg-surface-2 font-medium text-fg" : "text-muted hover:bg-surface-2 hover:text-fg",
                  )}
                >
                  <LayoutDashboard className="h-[16px] w-[16px] shrink-0 text-muted" aria-hidden />
                  <span className="truncate">Visão geral</span>
                  <LinkPending className="absolute right-1.5" />
                </Link>
                {subs.map((item) => {
                  const SubIcon = item.icon;
                  const active = subActive(item.href);
                  return (
                    <Link
                      key={item.key}
                      href={item.href}
                      aria-current={active ? "page" : undefined}
                      className={cn(
                        "relative flex h-9 items-center gap-3 rounded-lg px-3 text-[12px] transition-colors",
                        active ? "bg-surface-2 font-medium text-fg" : "text-muted hover:bg-surface-2 hover:text-fg",
                      )}
                    >
                      <SubIcon className="h-[16px] w-[16px] shrink-0 text-muted" aria-hidden />
                      <span className="truncate">{item.label}</span>
                      <LinkPending className="absolute right-1.5" />
                    </Link>
                  );
                })}
              </div>
            )}
          </div>
        );
      })}
    </nav>
  );

  return (
    <>
      <aside
        className={cn(
          "hidden shrink-0 flex-col border-r border-border/80 bg-bg transition-[width] duration-200 md:flex",
          collapsed ? "w-[68px]" : "w-[232px]",
        )}
      >
        <div className={cn("flex h-16 items-center px-4", collapsed ? "justify-center" : "justify-between")}>
          <Link href="/escritorio" aria-label="Início">
            <Brand compact={collapsed} />
          </Link>
        </div>

        {deptNav(collapsed)}

        <div className="border-t border-border p-2">
          <button
            type="button"
            onClick={toggle}
            aria-label={collapsed ? "Expandir menu lateral" : "Recolher menu lateral"}
            className={cn("flex h-9 w-full cursor-pointer items-center gap-3 rounded-md px-2.5 text-sm text-muted hover:bg-surface-2 hover:text-fg", collapsed && "justify-center px-0")}
          >
            {collapsed ? <PanelLeftOpen className="h-[18px] w-[18px]" aria-hidden /> : <PanelLeftClose className="h-[18px] w-[18px]" aria-hidden />}
            {collapsed ? null : <span>Recolher</span>}
          </button>
        </div>
      </aside>

      {mobileOpen ? (
        <ModalDialog label="Menu" onClose={onCloseMobile} className="lo-pop m-0 h-dvh max-h-none w-72 max-w-[calc(100vw-3rem)] border-r border-border bg-surface p-0 text-fg backdrop:bg-black/60 md:hidden">
          <div className="flex h-full flex-col [--scroll-bg:var(--surface)]">
            <div className="flex h-14 items-center justify-between border-b border-border px-3">
              <Brand />
              <button type="button" aria-label="Fechar menu" onClick={onCloseMobile} className="cursor-pointer rounded-md p-2 text-muted hover:bg-surface-2">
                <X className="h-4 w-4" aria-hidden />
              </button>
            </div>
            {deptNav(false)}
          </div>
        </ModalDialog>
      ) : null}
    </>
  );
}
