import fs from "node:fs";
import path from "node:path";
import { db } from "@/lib/db/client";
import { parseCsv } from "@/lib/import/csv";
import { clean, isLawyerQualification, mapCase, type Row } from "@/lib/import/astrea-map";
import { audit } from "@/server/services/audit.service";

/**
 * Correção das partes que o importador marcou como "nosso cliente" só porque o contato tinha cadastro
 * (partes de "Contatos das partes" e qualificação Advogado). Como o banco exige que parte ligada a um
 * cadastro seja cliente, a correção também desfaz o vínculo (o cadastro e o nome da parte continuam).
 * Só toca em partes criadas pela própria importação; vínculo feito à mão no LegalOS fica como está.
 */
type State = { isOurClient: boolean; clientId: string | null };
export type PartyReversal = { type: "astrea-party-fix"; organizationId: string; runAt: string; items: { id: string; caseId: string; before: State; after: State }[] };

/** As partes nascem na mesma transação do import_map do processo. */
const IMPORT_WINDOW_MS = 5 * 60_000;
const chunks = <T>(a: T[], n = 500) => Array.from({ length: Math.ceil(a.length / n) }, (_, i) => a.slice(i * n, (i + 1) * n));

function readCsv(dir: string, name: string): Row[] {
  const wanted = `${name}.csv`.normalize("NFC");
  const file = fs.readdirSync(dir).find((f) => f.normalize("NFC") === wanted);
  if (!file) throw new Error(`Arquivo ${wanted} não encontrado no backup.`);
  return parseCsv(fs.readFileSync(path.join(dir, file), "utf8"));
}

export async function fixAstreaParties(o: { organizationId: string; dir: string; apply?: boolean; actorUserId?: string; saveReversal?: (r: PartyReversal) => void }) {
  const { organizationId, apply = false } = o;
  if (apply && (!o.actorUserId || !o.saveReversal)) throw new Error("Para aplicar, informe o usuário e onde salvar a reversão.");
  if (o.actorUserId && !(await db.membership.findFirst({ where: { organizationId, userId: o.actorUserId, status: "ACTIVE" }, select: { id: true } }))) throw new Error("O usuário informado não é membro ativo do escritório.");

  const lawyer = new Set(readCsv(o.dir, "Qualificações").filter((q) => isLawyerQualification(q["Nome"])).map((q) => clean(q["Código"])));
  const maps = await db.importMap.findMany({ where: { organizationId, source: "astrea", entity: { in: ["case", "client"] } }, select: { entity: true, externalId: true, internalId: true, createdAt: true } });
  const clientMap = new Map(maps.filter((m) => m.entity === "client").map((m) => [m.externalId, m.internalId]));
  const caseMap = new Map(maps.filter((m) => m.entity === "case").map((m) => [m.externalId, m]));

  /** processo → cadastros que não são clientes nele (valor: veio de qualificação Advogado?) */
  const notClients = new Map<string, { importedAt: Date; clients: Map<string, boolean> }>();
  for (const row of readCsv(o.dir, "Processos")) {
    const d = mapCase(row);
    const m = d && caseMap.get(d.externalId);
    if (!d || !m) continue;
    const real = new Set(d.clientCodes.filter((_, i) => !lawyer.has(d.clientQualificationCodes[i] ?? "")).map((c) => clientMap.get(c)));
    const clients = new Map<string, boolean>();
    const add = (codes: string[], qualifications: string[], onlyLawyer: boolean) =>
      codes.forEach((code, i) => {
        const id = clientMap.get(code);
        const isLawyer = lawyer.has(qualifications[i] ?? "");
        if (id && !real.has(id) && !clients.has(id) && (!onlyLawyer || isLawyer)) clients.set(id, isLawyer);
      });
    add(d.clientCodes, d.clientQualificationCodes, true);
    add(d.partyCodes, d.partyQualificationCodes, false);
    if (clients.size) notClients.set(m.internalId, { importedAt: m.createdAt, clients });
  }

  const manual = new Set((await db.auditLog.findMany({ where: { organizationId, action: "case.party_add" }, select: { metadata: true } })).map((a) => (a.metadata as { partyId?: string } | null)?.partyId));
  const ignorados: Record<string, number> = {};
  const skip = (why: string) => { ignorados[why] = (ignorados[why] ?? 0) + 1; };
  const reversal: PartyReversal = { type: "astrea-party-fix", organizationId, runAt: new Date().toISOString(), items: [] };
  let desmarcar = 0, advogados = 0, tarefasComClienteDaParte = 0;
  const perClient = new Map<string, number>();
  for (const ids of chunks([...notClients.keys()])) {
    const parties = await db.caseParty.findMany({ where: { organizationId, caseId: { in: ids }, clientId: { not: null } } });
    const affected: { caseId: string; clientId: string }[] = [];
    for (const p of parties) {
      const c = notClients.get(p.caseId)!;
      const isLawyer = c.clients.get(p.clientId!);
      if (isLawyer === undefined) continue;
      if (manual.has(p.id) || Math.abs(p.createdAt.getTime() - c.importedAt.getTime()) > IMPORT_WINDOW_MS) { skip("vínculo feito no LegalOS"); continue; }
      const before = { isOurClient: p.isOurClient, clientId: p.clientId };
      const after = { isOurClient: false, clientId: null };
      desmarcar++;
      if (isLawyer) advogados++;
      perClient.set(p.clientId!, (perClient.get(p.clientId!) ?? 0) + 1);
      reversal.items.push({ id: p.id, caseId: p.caseId, before, after });
      affected.push({ caseId: p.caseId, clientId: p.clientId! });
    }
    if (affected.length) tarefasComClienteDaParte += await db.task.count({ where: { organizationId, deletedAt: null, OR: affected } });
  }

  let aplicados = 0;
  if (apply && reversal.items.length) {
    o.saveReversal!(reversal);
    for (const part of chunks(reversal.items, 100)) {
      await db.$transaction(async (tx) => {
        for (const i of part) aplicados += (await tx.caseParty.updateMany({ where: { id: i.id, organizationId, ...i.before }, data: i.after })).count;
      }, { timeout: 60_000 });
    }
    await audit({ action: "import.astrea_party_fix", organizationId, userId: o.actorUserId!, resourceType: "organization", resourceId: organizationId, metadata: { aplicados } });
  }
  return { apply, desmarcar, advogados, maioresRepeticoes: [...perClient.values()].sort((a, b) => b - a).slice(0, 5), tarefasComClienteDaParte, ignorados, aplicados, reversal };
}

export async function revertPartyFix(reversal: PartyReversal, o: { apply?: boolean; actorUserId?: string } = {}) {
  if (reversal.type !== "astrea-party-fix") throw new Error("Este arquivo não é uma reversão da correção de partes.");
  const { organizationId } = reversal;
  let revertiveis = 0, alterados = 0;
  for (const part of chunks(reversal.items, 100)) {
    await db.$transaction(async (tx) => {
      for (const i of part) {
        const where = { id: i.id, organizationId, ...i.after };
        const n = o.apply ? (await tx.caseParty.updateMany({ where, data: i.before })).count : await tx.caseParty.count({ where });
        if (n) revertiveis++; else alterados++;
      }
    }, { timeout: 60_000 });
  }
  if (o.apply && revertiveis) await audit({ action: "import.astrea_party_fix_revert", organizationId, userId: o.actorUserId, resourceType: "organization", resourceId: organizationId, metadata: { revertidos: revertiveis } });
  return { apply: Boolean(o.apply), revertiveis, alterados };
}
