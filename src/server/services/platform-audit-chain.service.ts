/**
 * "Trilha que não se apaga": o banco sela cada evento de auditoria encadeado ao anterior (migration
 * audit_chain); aqui fica a conferência. Eventos anteriores ao selo não são conferidos.
 * Limite: quem tiver acesso de administrador ao banco consegue refazer a cadeia inteira.
 */
import { Prisma } from "@prisma/client";
import { db } from "@/lib/db/client";
import { assertPlatform, type PlatformCtx } from "./platform.service";

export type ChainProblemKind = "alterado" | "apagado" | "elo" | "sequencia" | "fim" | "sem_selo";
export type ChainProblem = { kind: ChainProblemKind; count: number; firstSeq: number | null };
export type ChainCheck = { checkedAt: Date; ok: boolean; total: number; problems: ChainProblem[] };

export const CHAIN_PROBLEM_LABEL: Record<ChainProblemKind, string> = {
  alterado: "Evento alterado depois de gravado",
  apagado: "Evento apagado",
  elo: "Selo que não bate com o anterior",
  sequencia: "Buraco na numeração dos selos",
  fim: "Fim da trilha não confere",
  sem_selo: "Evento novo sem selo",
};

export async function verifyAuditChain(): Promise<ChainCheck> {
  // sela o que ficou pendente (transação curta: a conferência em si não bloqueia quem grava)
  await db.$queryRaw`SELECT audit_chain_drain()::text`;
  const { rows, total, headHash } = await db.$transaction(async (tx) => {
    const rows = await tx.$queryRaw<{ kind: ChainProblemKind; n: bigint; first: bigint | null }[]>`
      WITH c AS (
        SELECT *, lag(seq) OVER (ORDER BY seq) AS prev_seq, lag(hash) OVER (ORDER BY seq) AS real_prev FROM audit_chain
      ), j AS (
        SELECT c.*, a.id AS found,
          (a.id IS NOT NULL AND (
            c.digest <> audit_log_digest(a, c.organization_id, c.user_id)
            -- só pode ficar vazio se o escritório/usuário tiver mesmo deixado de existir
            OR (a.organization_id IS DISTINCT FROM c.organization_id AND NOT (a.organization_id IS NULL AND NOT EXISTS (SELECT 1 FROM organizations o WHERE o.id = c.organization_id)))
            OR (a.user_id IS DISTINCT FROM c.user_id AND NOT (a.user_id IS NULL AND NOT EXISTS (SELECT 1 FROM users u WHERE u.id = c.user_id)))
          )) AS changed
        FROM c LEFT JOIN audit_logs a ON a.id = c.audit_id
      ), p AS (
        SELECT 'alterado' AS kind, seq FROM j WHERE changed
        UNION ALL SELECT 'apagado', seq FROM j WHERE found IS NULL
        UNION ALL SELECT 'sequencia', seq FROM j WHERE seq <> coalesce(prev_seq, 0) + 1
        UNION ALL SELECT 'elo', seq FROM j WHERE prev_hash <> coalesce(real_prev, 'genesis') OR hash <> audit_chain_hash(prev_hash, seq, audit_id, digest)
        UNION ALL SELECT 'fim', h.seq FROM audit_chain_head h WHERE h.seq <> coalesce((SELECT max(seq) FROM audit_chain), 0)
          OR h.hash <> coalesce((SELECT x.hash FROM audit_chain x ORDER BY x.seq DESC LIMIT 1), 'genesis')
        UNION ALL SELECT 'sem_selo', NULL::bigint FROM audit_logs a, audit_chain_head h
          WHERE a.created_at > h.installed_at + interval '10 minutes'
            AND NOT EXISTS (SELECT 1 FROM audit_chain x WHERE x.audit_id = a.id)
            AND NOT EXISTS (SELECT 1 FROM audit_chain_pending q WHERE q.audit_id = a.id)
      )
      SELECT kind, count(*)::bigint AS n, min(seq) AS first FROM p GROUP BY kind ORDER BY kind`;
    const [t] = await tx.$queryRaw<{ n: bigint; hash: string | null }[]>`SELECT (SELECT count(*) FROM audit_chain)::bigint AS n, (SELECT hash FROM audit_chain_head WHERE id = 1) AS hash`;
    return { rows, total: Number(t?.n ?? 0), headHash: t?.hash ?? null };
  }, { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead, timeout: 110_000 });

  const problems: ChainProblem[] = rows.map((r) => ({ kind: r.kind, count: Number(r.n), firstSeq: r.first === null ? null : Number(r.first) }));
  // a ponta conferida da última vez tem de continuar na trilha (pega corte do final com a ponta reescrita)
  const [prev] = await db.$queryRaw<{ head_hash: string | null }[]>`SELECT head_hash FROM audit_chain_check ORDER BY id DESC LIMIT 1`;
  if (prev?.head_hash && prev.head_hash !== "genesis" && !problems.some((p) => p.kind === "fim")) {
    const [seen] = await db.$queryRaw<{ n: bigint }[]>`SELECT count(*)::bigint AS n FROM audit_chain WHERE hash = ${prev.head_hash}`;
    if (!Number(seen?.n ?? 0)) problems.push({ kind: "fim", count: 1, firstSeq: null });
  }
  const ok = problems.length === 0;
  // com falha, mantém a ponta antiga como referência: o alarme não se apaga sozinho na conferência seguinte
  const keep = ok ? headHash : prev?.head_hash ?? headHash;
  const [saved] = await db.$queryRaw<{ checked_at: Date }[]>`
    INSERT INTO audit_chain_check (ok, total, head_hash, problems) VALUES (${ok}, ${total}, ${keep}, ${JSON.stringify(problems)}::jsonb) RETURNING checked_at`;
  return { checkedAt: saved!.checked_at, ok, total, problems };
}

export async function verifyAuditChainAsPlatform(pc: PlatformCtx) {
  await assertPlatform(pc);
  return verifyAuditChain();
}

export async function lastAuditChainCheck(pc: PlatformCtx): Promise<ChainCheck | null> {
  await assertPlatform(pc);
  const [r] = await db.$queryRaw<{ checked_at: Date; ok: boolean; total: bigint; problems: ChainProblem[] }[]>`
    SELECT checked_at, ok, total, problems FROM audit_chain_check ORDER BY id DESC LIMIT 1`;
  return r ? { checkedAt: r.checked_at, ok: r.ok, total: Number(r.total), problems: r.problems } : null;
}
