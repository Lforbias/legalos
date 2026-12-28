"use client";

import { useEffect } from "react";
import { useRouter } from "next/navigation";
import { CHAT_STATUS_COLORS as C } from "@/lib/whatsapp/dashboard-colors";
import { formatMinutes } from "@/lib/whatsapp/format-duration";
import { Area, AreaChart, Bar, BarChart, CartesianGrid, Cell, LabelList, Legend, Pie, PieChart, ReferenceLine, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";

const axis = { tickLine: false, axisLine: false, tick: { fill: "var(--muted)", fontSize: 11 } } as const;
const tooltipStyle = { background: "var(--surface)", border: "1px solid var(--border)", borderRadius: 6, fontSize: 12 } as const;

/** Atualiza os números do painel periodicamente, sem recarregar a página. */
export function AutoRefresh({ seconds = 60 }: { seconds?: number }) {
  const router = useRouter();
  useEffect(() => {
    const id = setInterval(() => { if (document.visibilityState === "visible") router.refresh(); }, seconds * 1000);
    return () => clearInterval(id);
  }, [router, seconds]);
  return null;
}

export function StatusDonut({ data }: { data: { label: string; value: number; color: string }[] }) {
  const total = data.reduce((t, d) => t + d.value, 0);
  return (
    <div className="relative h-48 w-48" role="img" aria-label={`Situação das conversas: ${data.map((d) => `${d.label} ${d.value}`).join(", ")}`}>
      <ResponsiveContainer width="100%" height="100%">
        <PieChart>
          <Pie data={total ? data : [{ label: "Sem conversas", value: 1, color: "var(--surface-3)" }]} dataKey="value" nameKey="label" innerRadius="78%" outerRadius="100%" paddingAngle={total ? 1 : 0} stroke="none" isAnimationActive={false}>
            {(total ? data : [{ color: "var(--surface-3)" }]).map((d, i) => <Cell key={i} fill={d.color} />)}
          </Pie>
          {total ? <Tooltip contentStyle={tooltipStyle} /> : null}
        </PieChart>
      </ResponsiveContainer>
      <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center">
        <span className="text-2xl font-semibold tabular-nums">{total}</span>
        <span className="text-xs text-muted">conversas</span>
      </div>
    </div>
  );
}

export function NewChatsChart({ data }: { data: { label: string; newChats: number; attendances: number }[] }) {
  return (
    <div className="h-60 w-full" role="img" aria-label="Conversas novas e atendimentos iniciados por dia">
      <ResponsiveContainer width="100%" height="100%">
        <AreaChart data={data} margin={{ top: 18, right: 12, left: -18, bottom: 0 }}>
          <CartesianGrid vertical={false} stroke="var(--border)" strokeDasharray="2 4" />
          <XAxis dataKey="label" {...axis} />
          <YAxis allowDecimals={false} {...axis} />
          <Tooltip contentStyle={tooltipStyle} />
          <Legend wrapperStyle={{ fontSize: 12 }} />
          <Area type="monotone" dataKey="attendances" name="Atendimentos iniciados" stroke={C.open} fill={C.open} fillOpacity={0.08} strokeWidth={2} isAnimationActive={false}>
            <LabelList dataKey="attendances" position="top" fontSize={11} fill={C.open} />
          </Area>
          <Area type="monotone" dataKey="newChats" name="Conversas novas" stroke={C.inService} fill={C.inService} fillOpacity={0.08} strokeWidth={2} isAnimationActive={false}>
            <LabelList dataKey="newChats" position="top" fontSize={11} fill={C.inService} />
          </Area>
        </AreaChart>
      </ResponsiveContainer>
    </div>
  );
}

export function CumulativeChart({ data }: { data: { label: string; cumulative: number }[] }) {
  const values = data.map((d) => d.cumulative);
  const min = Math.min(...values), max = Math.max(...values);
  const pad = Math.max(2, Math.ceil((max - min) * 0.3));
  return (
    <div className="h-56 w-full" role="img" aria-label="Total acumulado de conversas por dia">
      <ResponsiveContainer width="100%" height="100%">
        <BarChart data={data} margin={{ top: 18, right: 8, left: -8, bottom: 0 }}>
          <CartesianGrid vertical={false} stroke="var(--border)" strokeDasharray="2 4" />
          <XAxis dataKey="label" {...axis} />
          <YAxis allowDecimals={false} domain={[Math.max(0, min - pad), max + pad]} {...axis} />
          <Tooltip contentStyle={tooltipStyle} cursor={{ fill: "var(--surface-2)" }} />
          <Bar dataKey="cumulative" name="Conversas no total" fill={C.inService} fillOpacity={0.18} stroke={C.inService} radius={[4, 4, 0, 0]} maxBarSize={56} isAnimationActive={false}>
            <LabelList dataKey="cumulative" position="top" fontSize={11} fill={C.inService} />
          </Bar>
        </BarChart>
      </ResponsiveContainer>
    </div>
  );
}

/** Enviadas para cima, recebidas para baixo — como no espelho do painel. */
export function MessagesChart({ data }: { data: { label: string; sent: number; received: number }[] }) {
  const rows = data.map((d) => ({ label: d.label, sent: d.sent, received: -d.received }));
  return (
    <div className="h-64 w-full" role="img" aria-label="Mensagens enviadas e recebidas por dia">
      <ResponsiveContainer width="100%" height="100%">
        <BarChart data={rows} stackOffset="sign" margin={{ top: 8, right: 8, left: -8, bottom: 0 }}>
          <CartesianGrid vertical={false} stroke="var(--border)" strokeDasharray="2 4" />
          <XAxis dataKey="label" {...axis} />
          <YAxis allowDecimals={false} tickFormatter={(v: number) => String(Math.abs(v))} {...axis} />
          <ReferenceLine y={0} stroke="var(--border-strong)" />
          <Tooltip contentStyle={tooltipStyle} cursor={{ fill: "var(--surface-2)" }} formatter={(v) => Math.abs(Number(v))} />
          <Legend wrapperStyle={{ fontSize: 12 }} />
          <Bar dataKey="sent" name="Enviadas" stackId="m" fill={C.resolved} fillOpacity={0.7} radius={[4, 4, 0, 0]} maxBarSize={56} isAnimationActive={false}>
            <LabelList dataKey="sent" position="insideTop" fontSize={11} fill="var(--fg)" formatter={(v) => (Number(v) ? String(v) : "")} />
          </Bar>
          <Bar dataKey="received" name="Recebidas" stackId="m" fill={C.inService} fillOpacity={0.55} radius={[0, 0, 4, 4]} maxBarSize={56} isAnimationActive={false}>
            <LabelList dataKey="received" position="insideBottom" fontSize={11} fill="var(--fg)" formatter={(v) => (Number(v) ? String(Math.abs(Number(v))) : "")} />
          </Bar>
        </BarChart>
      </ResponsiveContainer>
    </div>
  );
}

export function TimeChart({ data, color, label }: { data: { label: string; value: number | null }[]; color: string; label: string }) {
  return (
    <div className="h-44 w-full" role="img" aria-label={label}>
      <ResponsiveContainer width="100%" height="100%">
        <AreaChart data={data} margin={{ top: 20, right: 16, left: 16, bottom: 0 }}>
          <CartesianGrid vertical={false} stroke="var(--border)" strokeDasharray="2 4" />
          <XAxis dataKey="label" {...axis} />
          <YAxis hide />
          <Tooltip contentStyle={tooltipStyle} formatter={(v) => formatMinutes(Number(v))} />
          <Area type="monotone" dataKey="value" name={label} connectNulls stroke={color} fill={color} fillOpacity={0.1} strokeWidth={2} isAnimationActive={false}>
            <LabelList dataKey="value" position="top" fontSize={10} fill="var(--fg)" formatter={(v) => (v === null || v === undefined ? "" : formatMinutes(Number(v)))} />
          </Area>
        </AreaChart>
      </ResponsiveContainer>
    </div>
  );
}
