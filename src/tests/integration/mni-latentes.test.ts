import { beforeAll, describe, expect, it } from "vitest";
import { db } from "@/lib/db/client";
import { computeCnjCheck } from "@/lib/validation/br-documents";
import { totpCode, totpStep } from "@/lib/security/totp";
import { confirmEnrollment, startEnrollment } from "@/server/services/mfa.service";
import { consultCaseMni, createConnection, importAutosMni, syncAvisos } from "@/server/services/mni.service";
import { createCase } from "@/server/services/case.service";
import { autosContentXml, autosListXml, processoXml, semSucessoXml, soap } from "../fixtures/mni-samples";
import { META, makeOrgWithOwner } from "./helpers";

const caseBase = { number: "", legacyNumber: "", title: "Caso", area: "", court: "TRT5", courtUnit: "", courtState: "", subject: "", claimValue: "", status: "ACTIVE" as const, phase: "", distributedAt: "", confidential: false, notes: "", responsibleId: "", clientId: "", clientRole: "PLAINTIFF" as const };
const cnj = `0004321-${computeCnjCheck({ sequence: "0004321", year: "2024", segment: "5", court: "05", origin: "0001" })}.2024.5.05.0001`;
const digits = cnj.replace(/\D/g, "");

describe("MNI: defeitos latentes (serviço)", () => {
  let A: Awaited<ReturnType<typeof makeOrgWithOwner>>;
  let caseId = "";
  const base = { jtr: "5.05", authMode: "PASSWORD" as const, document: "52998224725", password: "x" };
  let first = ""; let second = "";

  beforeAll(async () => {
    process.env.CERT_ENCRYPTION_KEY = Buffer.alloc(32, 3).toString("base64");
    process.env.MFA_ENCRYPTION_KEY = Buffer.alloc(32, 9).toString("base64");
    A = await makeOrgWithOwner("mnil-A");
    const owner = await db.user.findUniqueOrThrow({ where: { id: A.ctx.userId } });
    const s = await startEnrollment(owner.id, owner.email);
    await confirmEnrollment(owner.id, totpCode(s.secret, totpStep()), META);
    caseId = (await createCase(A.ctx, { ...caseBase, number: cnj })).id;
    first = (await createConnection(A.ctx, { ...base, label: "1º grau", endpointUrl: "http://127.0.0.1:9/primeirograu" })).id;
    second = (await createConnection(A.ctx, { ...base, label: "2º grau", endpointUrl: "http://127.0.0.1:9/segundograu" })).id;
  });

  it("consulta os dois graus com chaves separadas; grau sem o processo não vira erro", async () => {
    const r = await consultCaseMni(A.ctx, caseId, async () => processoXml(digits));
    expect(r).toMatchObject({ total: 4, imported: 4 });
    expect(r.warnings).toBeUndefined();
    const only1g = await consultCaseMni(A.ctx, caseId, async (url) => (url.includes("segundo") ? semSucessoXml : processoXml(digits)));
    expect(only1g.warnings).toBeUndefined();
    const partial = await consultCaseMni(A.ctx, caseId, async (url) => (url.includes("segundo") ? "<html/>" : processoXml(digits)));
    expect(partial.warnings).toHaveLength(1);
    expect((await db.courtConnection.findUniqueOrThrow({ where: { id: second } })).lastStatus).toBe("ERROR");
  });

  it("aviso sem id deixa a sincronização como falha e não avança lastSyncAt", async () => {
    const before = (await db.courtConnection.findUniqueOrThrow({ where: { id: first } })).lastSyncAt;
    const r = await syncAvisos(A.ctx, first, async () => soap(`<consultarAvisosPendentesResposta><sucesso>true</sucesso><aviso/></consultarAvisosPendentesResposta>`));
    expect(r).toMatchObject({ found: 1, imported: 0, unidentified: 1 });
    const c = await db.courtConnection.findUniqueOrThrow({ where: { id: first } });
    expect(c.lastStatus).toBe("ERROR");
    expect(c.lastSyncAt).toEqual(before);
  });

  it("lote com documento sem conteúdo é reduzido e os outros são baixados", async () => {
    await db.courtConnection.update({ where: { id: second }, data: { enabled: false } });
    const excluded: string[] = [];
    const post = async (_u: string, xml: string) => {
      const ids = [...xml.matchAll(/<documento>(\d+)<\/documento>/g)].map((m) => m[1]!);
      return ids.length ? autosContentXml(digits, ids.filter((id) => id !== "7002")) : autosListXml(digits);
    };
    const r = await importAutosMni(A.ctx, caseId, post, [], (id) => excluded.push(id));
    expect(r).toMatchObject({ imported: 2, unavailable: 1, remaining: 0 });
    expect(excluded).toContain("7002");
  });
});
