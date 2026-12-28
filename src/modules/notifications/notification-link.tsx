"use client";

import Link from "next/link";
import { markNotificationReadAction } from "./actions";
import { safeAction } from "@/lib/safe-action";

/** Abrir o aviso também o marca como lido (era o que o sino fazia). Sem rede, só abre o link. */
export function NotificationLink({ id, read, href, className, children }: { id: string; read: boolean; href: string; className?: string; children: React.ReactNode }) {
  return (
    <Link href={href} className={className} onClick={() => { if (!read) void safeAction(() => markNotificationReadAction(id), ""); }}>
      {children}
    </Link>
  );
}
