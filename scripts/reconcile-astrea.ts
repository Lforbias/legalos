import "./load-env";
import fs from "node:fs";
import { parseAgendaListing, reconcileAstrea, revertReconcile } from "../src/server/import/astrea-reconcile";
import { actorId, arg, flag, reversalSaver, run } from "./astrea-cli";

const USO = `Uso: npx tsx scripts/reconcile-astrea.ts --org <id> --json <listagem da agenda.json> [--incluir-prazos] [--apply --email <você>] [--reversao arquivo.json]
     npx tsx scripts/reconcile-astrea.ts --reverter <arquivo de reversão> [--apply --email <você>]
Sem --apply é só SIMULAÇÃO (nada é gravado).`;

run(async () => {
  const apply = flag("apply");
  const revert = arg("reverter");
  if (revert) {
    console.log(await revertReconcile(JSON.parse(fs.readFileSync(revert, "utf8")), { apply, actorUserId: await actorId(apply) }));
    return;
  }
  const organizationId = arg("org");
  const file = arg("json");
  if (!organizationId || !/^[0-9a-f-]{36}$/i.test(organizationId) || !file) throw new Error(USO);
  const entries = parseAgendaListing(JSON.parse(fs.readFileSync(file, "utf8")));
  const { reversal, ...report } = await reconcileAstrea({ organizationId, entries, apply, includeDeadlines: flag("incluir-prazos"), actorUserId: await actorId(apply), saveReversal: reversalSaver("reconcile-astrea") });
  console.log(apply ? "Aplicado:" : "SIMULAÇÃO (nada foi gravado):");
  console.log(JSON.stringify({ ...report, seriamAlterados: apply ? undefined : reversal.items.length }, null, 2));
});
