import { PrismaClient } from "@prisma/client";
import { PrismaPg } from "@prisma/adapter-pg";

function createClient(): PrismaClient {
  const connectionString = process.env.DATABASE_URL;
  if (!connectionString) throw new Error("DATABASE_URL não definida.");
  // Prisma serializa datas em UTC. A sessão PostgreSQL usa o mesmo fuso para os defaults e as filas.
  // Sem limites, poucas operações presas enfileiram todas as requisições para sempre. Os tempos valem por comando
  // (não pela transação inteira), então a importação longa continua funcionando.
  const ms = (name: string, fallback: number) => {
    const v = Number(process.env[name]);
    return Number.isInteger(v) && v >= 0 && process.env[name]?.trim() ? v : fallback;
  };
  const adapter = new PrismaPg({
    connectionString,
    options: "-c timezone=UTC",
    max: ms("DATABASE_POOL_MAX", 10) || 10,
    connectionTimeoutMillis: ms("DATABASE_CONNECT_TIMEOUT_MS", 15_000),
    statement_timeout: ms("DATABASE_STATEMENT_TIMEOUT_MS", 120_000),
    idle_in_transaction_session_timeout: ms("DATABASE_IDLE_TX_TIMEOUT_MS", 300_000),
  });
  return new PrismaClient({ adapter, log: process.env.NODE_ENV === "development" ? ["warn", "error"] : ["error"] });
}

const globalForPrisma = globalThis as unknown as { prisma?: PrismaClient };

/** Cliente único (singleton em dev para sobreviver ao hot reload). */
export const db: PrismaClient = globalForPrisma.prisma ?? createClient();
if (process.env.NODE_ENV !== "production") globalForPrisma.prisma = db;

export type Tx = Parameters<Parameters<PrismaClient["$transaction"]>[0]>[0];
