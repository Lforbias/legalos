import fs from "node:fs";
import path from "node:path";
import { db } from "../src/lib/db/client";

/** Peças comuns dos scripts de correção do Astrea (simulação por padrão). */
export function arg(name: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : undefined;
}
export const flag = (name: string) => process.argv.includes(`--${name}`);

export async function actorId(required: boolean): Promise<string | undefined> {
  const email = arg("email")?.trim().toLowerCase();
  if (!email) {
    if (required) throw new Error("Para --apply informe --email <seu e-mail no LegalOS>.");
    return undefined;
  }
  const user = await db.user.findUnique({ where: { email }, select: { id: true } });
  if (!user) throw new Error("Nenhum usuário com este e-mail.");
  return user.id;
}

/** Nunca sobrescreve um arquivo de reversão existente. */
export function reversalSaver(prefix: string) {
  const file = path.resolve(arg("reversao") ?? `${prefix}-reversao-${new Date().toISOString().replace(/[:.]/g, "-")}.json`);
  return (data: unknown) => {
    fs.writeFileSync(file, JSON.stringify(data, null, 2), { flag: "wx", mode: 0o600 });
    console.log(`Reversão salva em ${file}`);
  };
}

export function run(main: () => Promise<void>) {
  main()
    .catch((error) => {
      console.error("Falha:", error instanceof Error ? error.message : error);
      process.exitCode = 1;
    })
    .finally(() => db.$disconnect());
}
