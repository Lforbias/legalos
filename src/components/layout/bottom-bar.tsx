"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { CalendarClock, Home, MessageCircle, Plus, Search } from "lucide-react";
import { cn } from "@/lib/utils";
import { CreateMenu, type CreatePermissions } from "./create-menu";

const ITEM = "relative flex h-14 w-full flex-col items-center justify-center gap-0.5 text-[11px]";

/** Barra fixa do celular: o que se usa todo dia fica a um toque do polegar. */
export function BottomBar({ create, canAgenda, canChat, chatBadge, searchOpen, onSearch }: { create: CreatePermissions; canAgenda: boolean; canChat: boolean; chatBadge: number; searchOpen: boolean; onSearch: () => void }) {
  const pathname = usePathname();
  const link = (href: string, label: string, Icon: typeof Home, badge = 0) => {
    const active = pathname === href || pathname.startsWith(`${href}/`);
    return (
      <Link href={href} aria-current={active ? "page" : undefined} className={cn(ITEM, active ? "font-semibold text-primary-text" : "text-muted")}>
        <Icon className="h-5 w-5" aria-hidden />
        {label}
        {badge > 0 ? <span className="absolute left-1/2 top-1 ml-1 flex h-4 min-w-4 items-center justify-center rounded-full bg-primary px-1 text-[10px] font-semibold text-primary-fg">{badge > 99 ? "99+" : badge}<span className="sr-only"> não lidas</span></span> : null}
      </Link>
    );
  };
  return (
    <nav aria-label="Atalhos do celular" className="relative z-30 flex shrink-0 items-center border-t border-border bg-surface pb-[env(safe-area-inset-bottom)] md:hidden print:hidden">
      <div className="flex-1">{link("/escritorio", "Início", Home)}</div>
      {canAgenda ? <div className="flex-1">{link("/agenda", "Agenda", CalendarClock)}</div> : null}
      <div className="flex flex-1 justify-center">
        <CreateMenu
          {...create}
          panelClassName="bottom-full mb-2 max-h-[70dvh] overflow-y-auto"
          trigger={
            <span className="flex h-14 flex-col items-center justify-center gap-0.5 px-3 text-[11px] font-semibold text-primary-text">
              <span className="flex h-7 w-7 items-center justify-center rounded-full bg-primary text-primary-fg"><Plus className="h-4 w-4" aria-hidden /></span>
              Criar
            </span>
          }
        />
      </div>
      {canChat ? <div className="flex-1">{link("/atendimento", "Conversas", MessageCircle, chatBadge)}</div> : null}
      <div className="flex-1">
        <button type="button" aria-label="Buscar" aria-expanded={searchOpen} onClick={onSearch} className={cn(ITEM, "cursor-pointer", searchOpen ? "font-semibold text-primary-text" : "text-muted")}>
          <Search className="h-5 w-5" aria-hidden />
          Buscar
        </button>
      </div>
    </nav>
  );
}
