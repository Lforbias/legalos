"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { ArrowLeft } from "lucide-react";
import { originLabel } from "@/lib/navigation/back-origin";
import { useNavMemory } from "./navigation-memory";

/** Link de voltar: para a tela de onde a pessoa veio; sem origem conhecida, para `href`. */
export function RecordBackLink({ href, children }: { href: string; children: React.ReactNode }) {
  const origin = useNavMemory().origins[usePathname()];
  const label = origin ? originLabel(origin) : null;
  return <Link href={label ? origin! : href} className="mb-4 inline-flex items-center gap-1.5 rounded text-xs text-muted transition-colors hover:text-fg focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary"><ArrowLeft className="h-3.5 w-3.5" aria-hidden />{label ?? children}</Link>;
}
