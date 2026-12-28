"use client";

import { usePathname, useRouter } from "next/navigation";
import { Activity, FolderOpen, Bell, Building2, Check, CircleHelp, LogOut, Menu as MenuIcon, Plus, Search, User } from "lucide-react";
import * as React from "react";
import { Menu, MenuItem } from "@/components/ui/menu";
import Link from "next/link";
import { logoutAction } from "@/modules/auth/actions";
import { switchOrganizationAction } from "@/modules/organizations/actions";
import { GlobalSearch } from "./global-search";
import { OFFICE_ACTIVITY_TOGGLE } from "@/modules/office-activity/office-activity-panel";
import { ThemeMenuItems, useApplyTheme } from "./theme-toggle";
import { CreateMenu, type CreatePermissions } from "./create-menu";
import { NAV_ITEMS } from "@/config/navigation";
import { EVOLUTION_NAV } from "@/config/evolution-navigation";
import { InstallAppButton } from "@/components/pwa/install-app-button";
import { openFeedback } from "@/modules/feedback/feedback-button";
import { safeAction } from "@/lib/safe-action";

type Org = { id: string; name: string; roleName: string };

export function Topbar({
  user,
  organizations,
  activeOrganizationId,
  visibleKeys,
  evolutionKeys,
  create,
  officeAdmins = [],
  notifications,
  searchOpen,
  onToggleSearch,
  onOpenMobile,
  wrapOnMobile = false,
  showActivity = false,
}: {
  user: { name: string; email: string };
  organizations: Org[];
  activeOrganizationId: string;
  visibleKeys: string[];
  evolutionKeys?: string[];
  create: CreatePermissions;
  officeAdmins?: string[];
  notifications: { unread: number };
  searchOpen: boolean;
  onToggleSearch: () => void;
  onOpenMobile: () => void;
  wrapOnMobile?: boolean;
  showActivity?: boolean;
}) {
  const router = useRouter();
  const [, startTransition] = React.useTransition();
  useApplyTheme();
  // falha de rede numa ação do topo: o aviso fica no próprio menu e a tela de baixo (com o que foi digitado) continua
  const [menuError, setMenuError] = React.useState<string | null>(null);
  const offline = "Sem conexão: não foi possível concluir. Verifique a internet e tente de novo.";
  const active = organizations.find((o) => o.id === activeOrganizationId);
  const initials = user.name
    .split(" ")
    .filter(Boolean)
    .slice(0, 2)
    .map((p) => p[0]?.toUpperCase())
    .join("");

  // no celular o topo mostra o nome da tela: o item de menu com o endereço mais específico
  const pathname = usePathname();
  const screenName = [...NAV_ITEMS, ...EVOLUTION_NAV]
    .filter((n) => pathname === n.href || pathname.startsWith(`${n.href}/`))
    .sort((a, b) => b.href.length - a.href.length)[0]?.label;

  const renderOrgs = (close: () => void) => (
    <>
      <p className="px-2.5 py-1 text-[11px] font-medium uppercase tracking-wide text-muted">Seus escritórios</p>
      {menuError ? <p role="alert" className="max-w-64 px-2.5 py-1 text-xs text-danger">{menuError}</p> : null}
      {organizations.map((o) => (
        <MenuItem
          key={o.id}
          onClick={() => {
            if (o.id === activeOrganizationId) return close();
            startTransition(async () => {
              setMenuError(null);
              const res = await safeAction(() => switchOrganizationAction(o.id), offline);
              if (!res.ok) return setMenuError(res.message ?? offline);
              close();
              router.push("/dashboard");
              router.refresh();
            });
          }}
        >
          <span className="min-w-0 flex-1">
            <span className="block truncate">{o.name}</span>
            <span className="block text-xs text-muted">{o.roleName}</span>
          </span>
          {o.id === activeOrganizationId ? <Check className="h-4 w-4 text-primary-text" aria-hidden /> : null}
        </MenuItem>
      ))}
      <div className="my-1 border-t border-border" />
      <MenuItem
        onClick={() => {
          close();
          router.push("/onboarding");
        }}
      >
        <Plus className="h-4 w-4" aria-hidden /> Novo escritório
      </MenuItem>
    </>
  );

  return (
    <>
    <header className={`sticky top-0 z-20 flex shrink-0 items-center bg-bg/95 backdrop-blur-xl md:px-7 ${wrapOnMobile ? "min-h-[72px] flex-wrap gap-1 px-2 py-1 sm:h-[72px] sm:flex-nowrap sm:gap-2 sm:px-3 sm:py-0" : "h-16 gap-2 px-3"}`}>
      <button type="button" aria-label="Abrir menu" onClick={onOpenMobile} className="cursor-pointer rounded-md p-2 text-muted hover:bg-surface-2 md:hidden">
        <MenuIcon className="h-5 w-5" aria-hidden />
      </button>

      <div className="hidden w-full max-w-[420px] min-w-0 xl:block">
        <GlobalSearch visibleKeys={visibleKeys} evolutionKeys={evolutionKeys} canCreateClient={create.canCreateClient} />
      </div>
      <p className="min-w-0 flex-1 truncate text-sm font-semibold md:hidden" data-testid="topbar-screen-name">{screenName}</p>
      <div className="hidden flex-1 md:block" />
      <button
        type="button"
        aria-label="Buscar"
        aria-expanded={searchOpen}
        onClick={onToggleSearch}
        className="hidden h-9 w-9 cursor-pointer items-center justify-center rounded-md text-muted hover:bg-surface-2 hover:text-fg md:flex xl:hidden"
      >
        <Search className="h-4 w-4" aria-hidden />
      </button>

      <div className="hidden md:block">
      <Menu
        label="Trocar de escritório"
        trigger={
          <span className="flex h-10 max-w-[200px] lg:max-w-[220px] xl:max-w-[340px] items-center gap-2 rounded-lg border border-border/60 bg-surface px-3 text-sm transition-colors hover:bg-surface-2">
            <Building2 className="h-4 w-4 shrink-0 text-primary-text" aria-hidden />
            <span className="hidden truncate lg:inline">{active?.name ?? "Escritório"}</span>
          </span>
        }
      >
        {renderOrgs}
      </Menu>
      </div>

      {/* no celular o Criar fica na barra de baixo */}
      <div className="hidden md:block">
        <CreateMenu
          {...create}
          trigger={
            <span className="flex h-10 items-center gap-1.5 rounded-lg bg-primary px-3.5 text-sm font-semibold text-primary-fg shadow-sm transition hover:bg-primary-hover">
              <Plus className="h-4 w-4" aria-hidden />
              Criar
            </span>
          }
        />
      </div>

      {showActivity ? (
        <button type="button" aria-label="Abrir atividades do escritório" title="Atividades do escritório" data-testid="office-activity-toggle" onClick={() => window.dispatchEvent(new Event(OFFICE_ACTIVITY_TOGGLE))} className="hidden h-10 w-10 cursor-pointer items-center justify-center rounded-lg text-muted transition-colors hover:bg-surface-2 hover:text-fg lg:flex">
          <Activity className="h-4 w-4" aria-hidden />
        </button>
      ) : null}

      {/* um só lugar de avisos: o sino abre a aba "Para mim" da Central */}
      <Link href="/alertas?aba=mim" aria-label={notifications.unread > 0 ? `Notificações (${notifications.unread} não lidas)` : "Notificações"} title="Avisos" className="relative flex h-10 w-10 shrink-0 items-center justify-center rounded-lg text-muted transition-colors hover:bg-surface-2 hover:text-fg">
        <Bell className="h-4 w-4" aria-hidden />
        {notifications.unread > 0 ? (
          <span className="absolute right-1 top-1 flex h-4 min-w-4 items-center justify-center rounded-full bg-primary px-1 text-[10px] font-semibold text-primary-fg">{notifications.unread > 99 ? "99+" : notifications.unread}</span>
        ) : null}
      </Link>

      <div className="hidden md:block">
      <Menu
        label="Ajuda e suporte"
        trigger={
          <span className="flex h-10 w-10 items-center justify-center rounded-lg text-muted transition-colors hover:bg-surface-2 hover:text-fg">
            <CircleHelp className="h-4 w-4" aria-hidden />
          </span>
        }
      >
        {(close) => (
          <>
            <MenuItem
              onClick={() => {
                close();
                router.push("/ajuda");
              }}
            >
              Central de ajuda
            </MenuItem>
            <MenuItem onClick={() => { close(); router.push(`/ajuda?q=${encodeURIComponent("Preparar o escritório")}`); }}>
              Primeiros passos
            </MenuItem>
            <MenuItem onClick={() => { close(); router.push("/ajuda?palavras=1"); }}>
              Glossário
            </MenuItem>
            <MenuItem onClick={() => { close(); openFeedback(); }}>
              Reportar problema ou sugerir melhoria
            </MenuItem>
            {officeAdmins.length ? <p className="max-w-64 border-t border-border px-3 py-2 text-xs text-muted">Não achou? Pergunte a quem administra o escritório: {officeAdmins.join(", ")}.</p> : null}
          </>
        )}
      </Menu>
      </div>

      <InstallAppButton />

      <Menu
        label="Menu do usuário"
        trigger={
          <span className="flex h-9 w-9 items-center justify-center rounded-full border border-primary/20 bg-primary/10 text-xs font-semibold text-primary-text">{initials || "?"}</span>
        }
      >
        {(close) => (
          <>
            <div className="px-2.5 py-2">
              <p className="truncate text-sm font-medium">{user.name}</p>
              <p className="truncate text-xs text-muted">{user.email}</p>
            </div>
            <div className="my-1 border-t border-border" />
            <MenuItem
              onClick={() => {
                close();
                router.push("/conta");
              }}
            >
              <User className="h-4 w-4" aria-hidden /> Minha conta
            </MenuItem>
            {visibleKeys.includes("workspace") ? (
              <MenuItem onClick={() => { close(); router.push("/area-de-trabalho"); }}>
                <FolderOpen className="h-4 w-4" aria-hidden /> Pastas dos clientes
              </MenuItem>
            ) : null}
            {/* no celular, escritório e ajuda ficam aqui para o topo não apertar */}
            <div className="max-h-[50vh] overflow-y-auto md:hidden">
              <div className="my-1 border-t border-border" />
              {renderOrgs(close)}
              <div className="my-1 border-t border-border" />
              <MenuItem onClick={() => { close(); router.push("/ajuda"); }}>
                <CircleHelp className="h-4 w-4" aria-hidden /> Central de ajuda
              </MenuItem>
              <MenuItem onClick={() => { close(); openFeedback(); }}>Reportar problema ou sugerir melhoria</MenuItem>
            </div>
            <div className="my-1 border-t border-border" />
            <ThemeMenuItems close={close} />
            <form action={logoutAction}>
              <button type="submit" role="menuitem" className="flex w-full cursor-pointer items-center gap-2 rounded-md px-2.5 py-1.5 text-left text-sm hover:bg-surface-2">
                <LogOut className="h-4 w-4" aria-hidden /> Sair
              </button>
            </form>
          </>
        )}
      </Menu>
    </header>
    {searchOpen ? (
      <div className="border-b border-border bg-surface px-3 py-2 xl:hidden">
        <GlobalSearch visibleKeys={visibleKeys} evolutionKeys={evolutionKeys} idSuffix="-mobile" autoFocus canCreateClient={create.canCreateClient} />
      </div>
    ) : null}
    </>
  );
}

