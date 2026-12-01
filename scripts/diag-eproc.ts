import "./load-env";
import { db } from "../src/lib/db/client";

/** Diagnóstico do beta eproc: últimos trabalhos do robô e acessos. Não mostra segredos.  npx tsx scripts/diag-eproc.ts */
async function main() {
  const accesses = await db.portalAccess.findMany({
    where: { system: "eproc-portal" },
    select: { id: true, target: true, status: true, statusMessage: true, enabled: true, lastLoginAt: true, lastSyncAt: true },
  });
  console.log("=== ACESSOS EPROC ===");
  for (const a of accesses) console.log(`${a.target} | ${a.status} | ligado=${a.enabled} | login=${a.lastLoginAt?.toISOString() ?? "-"} | ${a.statusMessage ?? ""}`);
  const jobs = await db.robotJob.findMany({
    where: { accessId: { in: accesses.map((a) => a.id) } },
    orderBy: { createdAt: "desc" },
    take: 6,
    select: { kind: true, status: true, attempts: true, createdAt: true, startedAt: true, finishedAt: true, message: true, summary: true },
  });
  console.log("\n=== ÚLTIMOS TRABALHOS DO ROBÔ ===");
  for (const j of jobs) {
    const s = (j.summary ?? {}) as Record<string, unknown>;
    console.log(`\n--- ${j.kind} | ${j.status} | tentativas=${j.attempts} | criado=${j.createdAt.toISOString()} | iniciado=${j.startedAt?.toISOString() ?? "NUNCA (worker parado?)"}`);
    console.log(`mensagem: ${j.message ?? "-"}`);
    if (s.portfolio) console.log(`acervo: ${JSON.stringify(s.portfolio)}`);
    if (s.caseSync) console.log(`processo: ${JSON.stringify(s.caseSync)}`);
    const events = Array.isArray(s.terminalEvents) ? s.terminalEvents as { at: string; level: string; message: string }[] : [];
    for (const e of events.slice(-25)) console.log(`  [${e.at.slice(11, 19)}] ${e.level.padEnd(7)} ${e.message}`);
  }
  const imported = await db.caseEvent.count({ where: { kind: "COURT_PORTFOLIO_IMPORT" } });
  console.log(`\nProcessos criados pela importação do acervo (total): ${imported}`);
  await db.$disconnect();
}
void main().catch((e) => { console.error(e instanceof Error ? e.message : e); process.exit(1); });
