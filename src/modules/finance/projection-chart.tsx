"use client";

import { formatMoneyBR } from "@/lib/validation/money";
import { CartesianGrid, Legend, Line, LineChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";

export type ProjectionChartPoint = { label: string; receivable: number; payable: number };

const SERIES = [
  { key: "receivable", label: "A receber projetado", color: "var(--success)" },
  { key: "payable", label: "A pagar projetado", color: "var(--danger)" },
] as const;

function Tip({ active, payload, label }: { active?: boolean; payload?: { dataKey: string; value: number }[]; label?: string }) {
  if (!active || !payload?.length) return null;
  return (
    <div className="rounded-md border border-border bg-surface px-2.5 py-1.5 text-xs shadow-lg">
      <div className="mb-1 text-muted">{label}</div>
      {SERIES.map((s) => {
        const v = payload.find((p) => p.dataKey === s.key)?.value ?? 0;
        return (
          <div key={s.key} className="flex items-center gap-1.5 tabular-nums">
            <span className="inline-block h-2 w-2 rounded-full" style={{ background: s.color }} aria-hidden />
            <span className="text-muted">{s.label}:</span>
            <span className="font-semibold">{formatMoneyBR(v.toFixed(2))}</span>
          </div>
        );
      })}
    </div>
  );
}

const axisMoney = (n: number) => (Math.abs(n) >= 1000 ? `${Math.round(n / 100) / 10}k` : String(Math.round(n)));

/** Duas linhas: a receber e a pagar projetados no período. A tabela equivalente fica abaixo, para leitura sem o gráfico. */
export function ProjectionPayablesChart({ data }: { data: ProjectionChartPoint[] }) {
  return (
    <div>
      <div className="h-72 w-full" role="img" aria-label="Contas a receber e a pagar projetadas no período">
        <ResponsiveContainer width="100%" height="100%">
          <LineChart data={data} margin={{ top: 12, right: 12, left: 0, bottom: 0 }}>
            <CartesianGrid vertical={false} stroke="var(--border)" strokeDasharray="2 4" />
            <XAxis dataKey="label" tickLine={false} axisLine={false} tick={{ fill: "var(--muted)", fontSize: 11 }} interval="preserveStartEnd" />
            <YAxis width={48} tickLine={false} axisLine={false} tick={{ fill: "var(--muted)", fontSize: 11 }} tickFormatter={axisMoney} />
            <Tooltip content={<Tip />} />
            <Legend wrapperStyle={{ fontSize: 12 }} />
            {SERIES.map((s) => (
              <Line key={s.key} type="monotone" dataKey={s.key} name={s.label} stroke={s.color} strokeWidth={2.5} dot={data.length <= 31} isAnimationActive={false} />
            ))}
          </LineChart>
        </ResponsiveContainer>
      </div>
    </div>
  );
}
