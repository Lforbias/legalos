import { recordAppError } from "@/server/job-runs";

const EXPECTED = new Set(["ForbiddenError", "UnauthorizedError", "NotFoundError", "ValidationError", "ConflictError"]);

/** Erro de tela vira linha em app_errors com o código que a pessoa vê. */
export async function recordScreenError(err: unknown, digest: string): Promise<void> {
  const name = err instanceof Error ? err.name : "";
  if (EXPECTED.has(name)) return;
  // A mensagem do Prisma repete a consulta inteira, com valores (dados de clientes): guarda só o tipo e o código.
  const safe = name.startsWith("Prisma") ? `${name} ${(err as { code?: string }).code ?? ""}`.trim() : err;
  await recordAppError("tela", safe, digest);
}
