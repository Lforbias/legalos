import "./load-env";
import fs from "node:fs";
import { fixAstreaParties, revertPartyFix } from "../src/server/import/astrea-party-fix";
import { actorId, arg, flag, reversalSaver, run } from "./astrea-cli";

const USO = `Uso: npx tsx scripts/fix-astrea-parties.ts --org <id> --dir <pasta do backup CSV> [--apply --email <você>] [--reversao arquivo.json]
     npx tsx scripts/fix-astrea-parties.ts --reverter <arquivo de reversão> [--apply --email <você>]
Sem --apply é só SIMULAÇÃO (nada é gravado).`;

run(async () => {
  const apply = flag("apply");
  const revert = arg("reverter");
  if (revert) {
    console.log(await revertPartyFix(JSON.parse(fs.readFileSync(revert, "utf8")), { apply, actorUserId: await actorId(apply) }));
    return;
  }
  const organizationId = arg("org");
  const dir = arg("dir");
  if (!organizationId || !/^[0-9a-f-]{36}$/i.test(organizationId) || !dir) throw new Error(USO);
  const { reversal, ...report } = await fixAstreaParties({ organizationId, dir, apply, actorUserId: await actorId(apply), saveReversal: reversalSaver("fix-astrea-parties") });
  console.log(apply ? "Aplicado:" : "SIMULAÇÃO (nada foi gravado):");
  console.log(JSON.stringify({ ...report, seriamAlteradas: apply ? undefined : reversal.items.length }, null, 2));
});
