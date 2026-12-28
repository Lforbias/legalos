"use client";

import { Loader2 } from "lucide-react";
import { useLinkStatus } from "next/link";
import { cn } from "@/lib/utils";

/** Giro no link clicado enquanto a tela não chega. Precisa ficar DENTRO de um <Link>. */
export function LinkPending({ className }: { className?: string }) {
  const { pending } = useLinkStatus();
  return pending ? <Loader2 className={cn("h-3.5 w-3.5 shrink-0 animate-spin", className)} aria-hidden data-testid="link-pending" /> : null;
}
