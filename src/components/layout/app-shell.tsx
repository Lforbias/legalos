"use client";

import { usePathname } from "next/navigation";
import * as React from "react";
import { EvolutionSidebar } from "@/components/evolution/evolution-sidebar";
import { FeedbackButton } from "@/modules/feedback/feedback-button";
import { NavigationMemory } from "./navigation-memory";
import { NavigationProgress } from "./navigation-progress";
import { OfficeActivityPanel } from "@/modules/office-activity/office-activity-panel";
import { Topbar } from "./topbar";
import { BottomBar } from "./bottom-bar";
import type { CreatePermissions } from "./create-menu";

export function AppShell(props: {
  user: { name: string; email: string };
  organizations: { id: string; name: string; roleName: string }[];
  activeOrganizationId: string;
  visibleKeys: string[];
  chatBadge: number;
  coworkBadge?: number;
  evolutionKeys: string[];
  create: CreatePermissions;
  officeAdmins?: string[];
  canSeeActivity?: boolean;
  notifications: { unread: number };
  banner?: React.ReactNode;
  children: React.ReactNode;
}) {
  const pathname = usePathname();
  const fullBleed = pathname === "/atendimento" || pathname === "/cowork"; // Chat e Cowork ocupam a tela inteira, como aplicativos de mensagens
  const [mobileOpen, setMobileOpen] = React.useState(false);
  const close = React.useCallback(() => setMobileOpen(false), []);
  // a busca do celular abre tanto pelo topo quanto pela barra de baixo
  const [searchOpen, setSearchOpen] = React.useState(false);
  const toggleSearch = React.useCallback(() => setSearchOpen((v) => !v), []);
  // Troca de página: leva o foco ao conteúdo (sem isso o Tab continua no menu lateral).
  const main = React.useRef<HTMLElement>(null);
  const lastPath = React.useRef(pathname);
  React.useEffect(() => {
    if (lastPath.current === pathname) return;
    lastPath.current = pathname;
    // respeita o que a própria tela já focou (autoFocus, janela aberta)
    if (main.current?.contains(document.activeElement) || document.activeElement?.closest("dialog, [role=dialog]")) return;
    main.current?.focus({ preventScroll: true });
  }, [pathname]);
  const printStamp = React.useRef<HTMLSpanElement>(null);
  // Impressão: abre os blocos recolhidos (<details>) e carimba a data; depois volta como estava.
  React.useEffect(() => {
    let opened: HTMLDetailsElement[] = [];
    const before = () => {
      opened = Array.from(document.querySelectorAll<HTMLDetailsElement>("#conteudo details:not([open])"));
      opened.forEach((d) => { d.open = true; });
      if (printStamp.current) printStamp.current.textContent = new Date().toLocaleString("pt-BR", { dateStyle: "short", timeStyle: "short" });
    };
    const after = () => { opened.forEach((d) => { d.open = false; }); opened = []; };
    window.addEventListener("beforeprint", before);
    window.addEventListener("afterprint", after);
    return () => { window.removeEventListener("beforeprint", before); window.removeEventListener("afterprint", after); };
  }, []);
  const officeName = props.organizations.find((o) => o.id === props.activeOrganizationId)?.name ?? "";
  return (
    <div className="fixed inset-0 flex overflow-hidden" data-space="evolution" data-app-shell>
      <a href="#conteudo" className="sr-only focus:not-sr-only focus:absolute focus:left-2 focus:top-2 focus:z-50 focus:rounded-md focus:bg-primary focus:px-3 focus:py-2 focus:text-primary-fg">
        Pular para o conteúdo
      </a>
      <NavigationProgress />
      <NavigationMemory />
      <EvolutionSidebar visibleKeys={props.evolutionKeys} menuKeys={props.visibleKeys} chatBadge={props.chatBadge} coworkBadge={props.coworkBadge} mobileOpen={mobileOpen} onCloseMobile={close} />
      <div className="flex min-w-0 flex-1 flex-col" data-app-column>
        <Topbar
          user={props.user}
          organizations={props.organizations}
          activeOrganizationId={props.activeOrganizationId}
          visibleKeys={props.visibleKeys}
          evolutionKeys={props.evolutionKeys}
          create={props.create}
          officeAdmins={props.officeAdmins}
          notifications={props.notifications}
          wrapOnMobile
          searchOpen={searchOpen}
          onToggleSearch={toggleSearch}
          showActivity={!!props.canSeeActivity && !fullBleed}
          onOpenMobile={() => setMobileOpen(true)}
        />
        {props.banner}
        <main ref={main} id="conteudo" tabIndex={-1} className={fullBleed ? "min-h-0 flex-1 overflow-hidden outline-none" : "relative outline-none min-h-0 flex-1 overflow-y-auto overscroll-contain p-4 pb-20 md:p-7 md:pb-20 xl:p-8 xl:pb-20"}>
          <p className="hidden border-b border-border pb-2 text-xs print:mb-3 print:block">{officeName} · Impresso em <span ref={printStamp} /></p>
          {props.children}
        </main>
        <BottomBar create={props.create} canAgenda={props.evolutionKeys.includes("evo-mesa-agenda")} canChat={props.evolutionKeys.includes("evo-atendimento-conversas")} chatBadge={props.chatBadge} searchOpen={searchOpen} onSearch={toggleSearch} />
      </div>
      {props.canSeeActivity && !fullBleed ? <OfficeActivityPanel /> : null}
      <FeedbackButton organizationName={props.organizations.find((o) => o.id === props.activeOrganizationId)?.name ?? ""} userName={props.user.name} />
    </div>
  );
}
