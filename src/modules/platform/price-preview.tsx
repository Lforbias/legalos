"use client";

import * as React from "react";
import { Input } from "@/components/ui/form";

const money = (cents: number) => (cents / 100).toLocaleString("pt-BR", { style: "currency", currency: "BRL" });

/** Só simula: nada é salvo aqui. */
export function PricePreview({ paying, priceCents }: { paying: number; priceCents: number | null }) {
  const [value, setValue] = React.useState("");
  const next = Math.round(Number(value.replace(/\./g, "").replace(",", ".")) * 100);
  const current = priceCents ?? 0;
  return (
    <div className="flex flex-wrap items-center gap-2 text-sm">
      <Input aria-label="Simular outro preço" placeholder="Simular preço (R$)" inputMode="decimal" value={value} onChange={(e) => setValue(e.target.value)} className="w-44" />
      <p className="text-muted" role="status">
        {paying} {paying === 1 ? "escritório pagante" : "escritórios pagantes"} · hoje {money(current * paying)}/mês
        {value && Number.isFinite(next) && next >= 0 ? ` · com o novo preço ${money(next * paying)}/mês (${next >= current ? "+" : "−"}${money(Math.abs(next - current) * paying)})` : ""}
      </p>
    </div>
  );
}
