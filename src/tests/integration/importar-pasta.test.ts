import { beforeAll, describe, expect, it } from "vitest";
import { db } from "@/lib/db/client";
import { buildAuthUrl, DRIVE_READ_SCOPE, DRIVE_SCOPE, GOOGLE_FOLDER_MIME } from "@/lib/google/drive";
import { ForbiddenError } from "@/lib/permissions/check";
import { totpCode, totpStep } from "@/lib/security/totp";
import { finishDriveConnect, makeState, saveDriveCredentials, setDriveEnabled } from "@/server/services/google-drive.service";
import { confirmEnrollment, startEnrollment } from "@/server/services/mfa.service";
import { officeImportStatus, runOfficeImport, startOfficeImport } from "@/server/services/office-import.service";
import { META, addMember, makeOrgWithOwner } from "./helpers";

/** Pasta antiga falsa: área / cliente / subpasta / arquivo. */
const tree: Record<string, { id: string; name: string; dir?: boolean }[]> = {
  RAIZCLIENTES0001: [{ id: "area", name: "TRABALHISTA ", dir: true }],
  area: [{ id: "joao", name: "JOAO  DA CONCEICAO", dir: true }, { id: "outro", name: "FULANO SEM CADASTRO", dir: true }],
  joao: [{ id: "rg", name: "RG.pdf" }, { id: "sub", name: "PROTOCOLO", dir: true }, { id: "exe", name: "virus.exe" }],
  sub: [{ id: "peticao", name: "Inicial.pdf" }],
  outro: [{ id: "x", name: "x.pdf" }],
};
const json = (o: unknown) => new Response(JSON.stringify(o), { headers: { "Content-Type": "application/json" } });
const fake = (async (input: string | URL | Request) => {
  const url = new URL(String(input));
  if (url.hostname === "oauth2.googleapis.com") return json({ access_token: "A", refresh_token: "R", scope: `${DRIVE_SCOPE} ${DRIVE_READ_SCOPE}` });
  if (url.searchParams.get("alt") === "media") return new Response("%PDF-1.4 ficticio");
  const parent = /'([^']+)' in parents/.exec(url.searchParams.get("q") ?? "")?.[1] ?? "";
  return json({ files: (tree[parent] ?? []).map((x) => ({ id: x.id, name: x.name, mimeType: x.dir ? GOOGLE_FOLDER_MIME : "application/pdf" })) });
}) as typeof fetch;
const link = "https://drive.google.com/drive/folders/RAIZCLIENTES0001?usp=sharing";

describe("importação da pasta de clientes antiga", () => {
  let A: Awaited<ReturnType<typeof makeOrgWithOwner>>;
  let clientId: string;

  beforeAll(async () => {
    process.env.CERT_ENCRYPTION_KEY = Buffer.alloc(32, 3).toString("base64");
    process.env.MFA_ENCRYPTION_KEY = Buffer.alloc(32, 9).toString("base64");
    process.env.OFFICE_IMPORT_MIN_FREE_MB = "0"; // o teste não depende do disco da máquina
    A = await makeOrgWithOwner("importa-a");
    const s = await startEnrollment(A.owner.id, A.owner.email);
    await confirmEnrollment(A.owner.id, totpCode(s.secret, totpStep()), META);
    await saveDriveCredentials(A.ctx, { clientId: "cliente.apps.googleusercontent.com", clientSecret: "segredo-de-teste" });
    clientId = (await db.client.create({ data: { organizationId: A.org.id, type: "PERSON", name: "João da Conceição" } })).id;
    return async () => {
      await db.googleIntegration.deleteMany({ where: { organizationId: A.org.id } });
    };
  });

  it("só pede leitura no Google depois que a pasta é informada", () => {
    const p = { clientId: "c", redirectUri: "r", state: "s" };
    expect(buildAuthUrl(p)).not.toContain("drive.readonly");
    expect(buildAuthUrl({ ...p, read: true })).toContain("drive.readonly");
  });

  it("copia para os documentos do cliente de mesmo nome, sem repetir", async () => {
    const lawyer = await addMember(A.org.id, "LAWYER", "importa-adv");
    await expect(startOfficeImport(lawyer.ctx, link)).rejects.toBeInstanceOf(ForbiddenError);
    await startOfficeImport(A.ctx, link);
    await finishDriveConnect(A.ctx, { state: makeState(A.ctx), code: "c" }, fake);
    await setDriveEnabled(A.ctx, true);
    expect(await runOfficeImport({}, fake)).toMatchObject({ officeFiles: 2, officeFailures: 0 });
    const docs = await db.document.findMany({ where: { organizationId: A.org.id, clientId }, orderBy: { name: "asc" } });
    expect(docs.map((d) => d.name)).toEqual(["Inicial.pdf", "RG.pdf"]);
    expect(await officeImportStatus(A.ctx)).toMatchObject({ on: false, total: 2, done: 2, files: 2, skipped: 1, missing: ["TRABALHISTA / FULANO SEM CADASTRO"] });
    await startOfficeImport(A.ctx, link);
    expect(await runOfficeImport({}, fake)).toMatchObject({ officeFiles: 0 });
    expect(await db.document.count({ where: { organizationId: A.org.id } })).toBe(2);
  });
});
