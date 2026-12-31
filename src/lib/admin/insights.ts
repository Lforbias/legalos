/** Contas simples usadas nas telas do admin. Sem banco: fáceis de testar. */

const DAY = 86_400_000;

/** Turmas por semana de cadastro: quantos chegaram ao marco nos primeiros 7 dias. */
export function weeklyCohorts(rows: { createdAt: Date; reachedAt: Date | null }[], now = new Date(), weeks = 8) {
  const monday = (d: Date) => {
    const local = new Date(d.getTime() - 3 * 3_600_000); // horário de São Paulo
    return Date.UTC(local.getUTCFullYear(), local.getUTCMonth(), local.getUTCDate() - ((local.getUTCDay() + 6) % 7));
  };
  const current = monday(now);
  return Array.from({ length: weeks }, (_, i) => {
    const start = current - i * 7 * DAY;
    const mine = rows.filter((r) => monday(r.createdAt) === start);
    const reached = mine.filter((r) => r.reachedAt && r.reachedAt.getTime() - r.createdAt.getTime() < 7 * DAY).length;
    // a janela só fecha quando o último cadastro da semana completa 7 dias
    return { start: new Date(start), total: mine.length, reached, pct: mine.length ? Math.round((reached / mine.length) * 100) : null, open: now.getTime() < start + 14 * DAY };
  }).filter((w) => w.total > 0);
}

const RISKY = /cobran|pagament|pre[çc]o|senha|login|acesso|permiss|exclu|apaga|delet|migra|banco|seguran|certificado/i;

/** Mudança que mexe em dinheiro, acesso ou dados pede confirmação a mais. */
export const isRiskyChange = (p: { title: string; summary: string; area: string }) => RISKY.test(`${p.area} ${p.title} ${p.summary}`);

/** Junta as falhas por fonte para separar problema de fora de problema de um escritório. */
export function blameBySource(rows: { source: string; organization: string; enabled: boolean; lastStatus: string | null }[]) {
  const by = new Map<string, { all: Set<string>; failing: Set<string> }>();
  for (const r of rows) {
    if (!r.enabled) continue;
    const g = by.get(r.source) ?? { all: new Set<string>(), failing: new Set<string>() };
    g.all.add(r.organization);
    if (r.lastStatus === "ERROR") g.failing.add(r.organization);
    by.set(r.source, g);
  }
  const verdict = (failing: number, total: number) => {
    if (failing === 1) return total === 1 ? "Só há um escritório: não dá para saber" : "Provável problema desse escritório";
    return failing * 2 >= total ? "Provável problema no tribunal ou fornecedor" : "Vários falhando: conferir do nosso lado";
  };
  return [...by]
    .filter(([, g]) => g.failing.size > 0)
    .map(([source, g]) => ({ source, failing: g.failing.size, total: g.all.size, verdict: verdict(g.failing.size, g.all.size) }))
    .sort((a, b) => b.failing - a.failing);
}

/** Valor esperado por mês de fechamento, cheio e pesado pela chance. */
export function dealForecast(deals: { expectedCloseAt: Date | null; expectedMonthlyCents: number | null; probability: number }[]) {
  const by = new Map<string, { count: number; fullCents: number; weightedCents: number }>();
  let undated = 0;
  for (const d of deals) {
    if (!d.expectedCloseAt || !d.expectedMonthlyCents) {
      undated++;
      continue;
    }
    const month = d.expectedCloseAt.toISOString().slice(0, 7);
    const m = by.get(month) ?? { count: 0, fullCents: 0, weightedCents: 0 };
    m.count++;
    m.fullCents += d.expectedMonthlyCents;
    m.weightedCents += Math.round((d.expectedMonthlyCents * d.probability) / 100);
    by.set(month, m);
  }
  return { months: [...by].sort(([a], [b]) => a.localeCompare(b)).map(([month, v]) => ({ month, ...v })), undated };
}
