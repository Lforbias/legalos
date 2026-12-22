"use client";

import { usePathname } from "next/navigation";
import * as React from "react";
import { EvolutionSidebar } from "@/components/evolution/evolution-sidebar";
import { FeedbackButton } from "@/modules/feedback/feedback-button";
import { NavigationProgress } from "./navigation-progress";
import { OfficeActivityPanel } from "@/modules/office-activity/office-activity-panel";
import { Topbar } from "./topbar";

export function AppShell(props: {
  user: { name: string; email: string };
  organizations: { id: string; name: string; roleName: string }[];
  activeOrganizationId: string;
  visibleKeys: string[];
  chatBadge: number;
  coworkBadge?: number;
  evolutionKeys: string[];
  canInvite: boolean;
  canCreateClient: boolean;
  canCreateCase: boolean;
  canCreateTask: boolean;
  canSeeActivity?: boolean;
  notifications: { unread: number; items: { id: string; title: string; body: string | null; link: string | null; read: boolean }[] };
  banner?: React.ReactNode;
  children: React.ReactNode;
}) {
  const pathname = usePathname();
  const fullBleed = pathname === "/atendimento" || pathname === "/cowork"; // Chat e Cowork ocupam a tela inteira, como aplicativos de mensagens
  const [mobileOpen, setMobileOpen] = React.useState(false);
  const close = React.useCallback(() => setMobileOpen(false), []);
  return (
    <div className="fixed inset-0 flex overflow-hidden" data-space="evolution">
      <a href="#conteudo" className="sr-only focus:not-sr-only focus:absolute focus:left-2 focus:top-2 focus:z-50 focus:rounded-md focus:bg-primary focus:px-3 focus:py-2 focus:text-primary-fg">
        Pular para o conteúdo
      </a>
      <NavigationProgress />
      <EvolutionSidebar visibleKeys={props.evolutionKeys} menuKeys={props.visibleKeys} chatBadge={props.chatBadge} coworkBadge={props.coworkBadge} mobileOpen={mobileOpen} onCloseMobile={close} />
      <div className="flex min-w-0 flex-1 flex-col">
        <Topbar
          user={props.user}
          organizations={props.organizations}
          activeOrganizationId={props.activeOrganizationId}
          visibleKeys={props.visibleKeys}
          canInvite={props.canInvite}
          canCreateClient={props.canCreateClient}
          canCreateCase={props.canCreateCase}
          canCreateTask={props.canCreateTask}
          notifications={props.notifications}
          wrapOnMobile
          onOpenMobile={() => setMobileOpen(true)}
        />
        {props.banner}
        <main id="conteudo" tabIndex={-1} className={fullBleed ? "min-h-0 flex-1 overflow-hidden" : "relative min-h-0 flex-1 overflow-y-auto overscroll-contain p-4 pb-20 md:p-7 md:pb-20 xl:p-8 xl:pb-20"}>
          {props.children}
        </main>
      </div>
      {props.canSeeActivity && !fullBleed ? <OfficeActivityPanel /> : null}
      <FeedbackButton organizationName={props.organizations.find((o) => o.id === props.activeOrganizationId)?.name ?? ""} userName={props.user.name} />
    </div>
  );
}
