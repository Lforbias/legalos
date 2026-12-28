"use client";

import { usePathname } from "next/navigation";
import { PageHeader } from "@/components/layout/page-header";
import type { SettingsItem } from "@/config/settings";

/** Título das Configurações: no índice é "Configurações"; em cada subpágina é o nome da própria tela. */
export function SettingsHeader({ items }: { items: SettingsItem[] }) {
  const pathname = usePathname();
  const current = items.find((i) => i.href === pathname);
  return <PageHeader title={current?.label ?? "Configurações"} description={current?.description ?? "Encontre os ajustes do escritório, da equipe e das suas ferramentas."} />;
}
