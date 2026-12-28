"use client";

import Link from "next/link";
import { ArrowUpLeft } from "lucide-react";
import { useNavMemory } from "./navigation-memory";

/** Sai das pastas dos clientes para a tela de onde se entrou (ex.: a ficha do cliente). */
export function BackToAppLink() {
  const { lastApp } = useNavMemory();
  return <Link href={lastApp ?? "/dashboard"} className="inline-flex items-center gap-2 text-xs text-muted transition hover:text-fg"><ArrowUpLeft className="h-3.5 w-3.5" aria-hidden />Voltar ao LegalOS</Link>;
}
