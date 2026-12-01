import { spawnSync } from "node:child_process";
import { runMigrations } from "../../src/lib/db/migrate";
import { db } from "../../src/lib/db/client";

async function main() {
  const url = new URL(process.env.DATABASE_URL ?? "");
  if (url.hostname !== "db" || url.pathname !== "/legalos_pitch_demo") {
    throw new Error("A preparação só pode usar o banco isolado legalos_pitch_demo.");
  }
  await runMigrations(url.toString());
  const existing = await db.user.findUnique({ where: { email: "demo@escritoriomodelo.test" } });
  if (existing) {
    // Não sobrescrever alterações feitas durante uma apresentação.
    if (await db.whatsappConversation.count() < 4) {
      throw new Error("Preparação incompleta. Recrie apenas a demo seguindo docs/pitch.md.");
    }
    console.log("Demo já preparada; dados preservados.");
    return;
  }
  const result = spawnSync("node_modules/.bin/tsx", ["scripts/demo-seed.ts"], {
    stdio: "inherit", env: process.env,
  });
  if (result.error || result.status !== 0) throw new Error("Falha ao preparar dados fictícios.");
}
main().catch((error) => { console.error(error); process.exitCode = 1; })
  .finally(() => db.$disconnect());
