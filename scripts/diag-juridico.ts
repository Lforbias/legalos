import "./load-env";
import { db } from "../src/lib/db/client";

/** Raio-X do Jurídico por escritório (sem segredos e sem conteúdo de processo).  npx tsx scripts/diag-juridico.ts */
const q = <T>(sql: TemplateStringsArray, ...v: unknown[]) => db.$queryRaw<T[]>(sql, ...v);
async function main() {
  const orgs = await q<{ id: string; name: string }>`SELECT id, name FROM organizations WHERE deleted_at IS NULL ORDER BY created_at`;
  for (const o of orgs) {
    const [c] = await q<Record<string, bigint>>`
      SELECT count(*) total,
        count(*) FILTER (WHERE number IS NULL OR number = '') sem_cnj,
        count(*) FILTER (WHERE number IS NOT NULL AND length(regexp_replace(number, '\\D', '', 'g')) <> 20) cnj_mal_formatado,
        count(*) FILTER (WHERE court IS NULL OR court = '') sem_tribunal,
        count(*) FILTER (WHERE court_system IS NULL OR court_system = '') sem_sistema,
        count(*) FILTER (WHERE court_unit IS NULL OR court_unit = '') sem_vara,
        count(*) FILTER (WHERE title LIKE 'Processo %') titulo_generico,
        count(*) FILTER (WHERE NOT EXISTS (SELECT 1 FROM case_parties p WHERE p.case_id = cases.id)) sem_partes,
        count(*) FILTER (WHERE NOT EXISTS (SELECT 1 FROM case_members m WHERE m.case_id = cases.id)) sem_responsavel
      FROM cases WHERE organization_id = ${o.id}::uuid AND deleted_at IS NULL`;
    if (!c || Number(c.total) === 0) { console.log(`\n### ${o.name}: sem processos`); continue; }
    console.log(`\n### ${o.name}`);
    console.log(Object.entries(c).map(([k, v]) => `${k}=${Number(v)}`).join(" | "));
    const sys = await q<{ court: string | null; court_system: string | null; n: bigint }>`
      SELECT court, court_system, count(*) n FROM cases WHERE organization_id = ${o.id}::uuid AND deleted_at IS NULL GROUP BY 1,2 ORDER BY n DESC LIMIT 15`;
    console.log("Tribunal × sistema:", sys.map((r) => `${r.court ?? "?"}/${r.court_system ?? "?"}=${Number(r.n)}`).join(", "));
    const jtr = await q<{ jtr: string; n: bigint }>`
      SELECT substr(regexp_replace(number, '\\D', '', 'g'), 14, 3) jtr, count(*) n FROM cases
      WHERE organization_id = ${o.id}::uuid AND deleted_at IS NULL AND length(regexp_replace(number, '\\D', '', 'g')) = 20 GROUP BY 1 ORDER BY n DESC LIMIT 12`;
    console.log("Pelo CNJ (J.TR):", jtr.map((r) => `${r.jtr.slice(0, 1)}.${r.jtr.slice(1)}=${Number(r.n)}`).join(", "));
    const dup = await q<{ d: string; n: bigint }>`
      SELECT regexp_replace(number, '\\D', '', 'g') d, count(*) n FROM cases WHERE organization_id = ${o.id}::uuid AND deleted_at IS NULL AND number IS NOT NULL
      GROUP BY 1 HAVING count(*) > 1 ORDER BY n DESC LIMIT 10`;
    console.log(`CNJ duplicado: ${dup.length}${dup.length ? " (ex.: " + dup.slice(0, 5).map((r) => r.d).join(", ") + ")" : ""}`);
    const [s] = await q<Record<string, bigint>>`
      SELECT count(DISTINCT case_id) processos_sincronizados, count(*) execucoes,
        count(*) FILTER (WHERE status = 'complete') completas, count(*) FILTER (WHERE status = 'partial') parciais
      FROM court_syncs WHERE organization_id = ${o.id}::uuid`;
    console.log("Sincronização:", Object.entries(s ?? {}).map(([k, v]) => `${k}=${Number(v)}`).join(" | "));
    const [d] = await q<Record<string, bigint>>`
      SELECT (SELECT count(*) FROM case_events WHERE organization_id = ${o.id}::uuid AND kind = 'COURT_MOVEMENT') eventos_tribunal,
             (SELECT count(*) FROM documents WHERE organization_id = ${o.id}::uuid AND external_key LIKE 'court:%' AND deleted_at IS NULL) documentos_tribunal,
             (SELECT count(*) FROM case_events WHERE organization_id = ${o.id}::uuid AND kind IN ('COURT_PORTFOLIO_IMPORT','COURT_PORTFOLIO_LINK')) marcados_acervo`;
    console.log("Dados do tribunal:", Object.entries(d ?? {}).map(([k, v]) => `${k}=${Number(v)}`).join(" | "));
    const acc = await q<{ target: string; status: string; n: bigint }>`SELECT target, status, count(*) n FROM portal_accesses WHERE organization_id = ${o.id}::uuid GROUP BY 1,2`;
    console.log("Conexões:", acc.length ? acc.map((a) => `${a.target}:${a.status}`).join(", ") : "nenhuma");
  }
  await db.$disconnect();
}
void main().catch((e) => { console.error(e instanceof Error ? e.message : e); process.exit(1); });
