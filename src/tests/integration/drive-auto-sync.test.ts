import { beforeAll, describe, expect, it } from "vitest";
import { db } from "@/lib/db/client";
import { DRIVE_SCOPE } from "@/lib/google/drive";
import { totpCode, totpStep } from "@/lib/security/totp";
import { createCase } from "@/server/services/case.service";
import type { ClientInput } from "@/modules/clients/schemas";
import { createClient } from "@/server/services/client.service";
import { addDocumentVersion, uploadDocument } from "@/server/services/document.service";
import {
  finishDriveConnect, getDriveAutoSyncStatus, includeOldDocumentsInDrive, makeState, retryDriveFailures, runDriveAutoSync, saveDriveCredentials, sendDocumentToDrive, setDriveAutoSync, setDriveEnabled,
} from "@/server/services/google-drive.service";
import { confirmEnrollment, startEnrollment } from "@/server/services/mfa.service";
import { META, makeOrgWithOwner } from "./helpers";

const KEY = Buffer.alloc(32, 3).toString("base64");
const SECRET = "GOCSPX-segredo-do-escritorio-auto";
const pdf = (tag: string) => Buffer.from(`%PDF-1.4\n% ${tag}\n%%EOF`);
const clientBase = (name: string, document: string): ClientInput => ({
  type: "PERSON", status: "ACTIVE", name, tradeName: "", document, email: "", phone: "", birthDate: "", tags: "", notes: "", addressZip: "", addressStreet: "", addressNumber: "", addressComplement: "", addressDistrict: "", addressCity: "", addressState: "",
});
const caseBase = { legacyNumber: "", number: "", title: "Caso", area: "", court: "", courtUnit: "", courtState: "", subject: "", claimValue: "", status: "ACTIVE" as const, phase: "", distributedAt: "", confidential: false, notes: "", responsibleId: "", clientId: "", clientRole: "PLAINTIFF" as const };

/** Google falso com pastas de verdade (pai + marca) e troca de conteúdo de arquivo. `down` simula o Google fora do ar. */
function fakeDrive() {
  const folders = new Map<string, { id: string; name: string; parent: string }>(); // chave: pai|marca (ou pai|nome)
  const files = new Map<string, { name: string; parent: string; bytes: string }>();
  const state = { down: false, uploads: 0, patches: 0 };
  const json = (o: unknown, status = 200) => new Response(JSON.stringify(o), { status, headers: { "Content-Type": "application/json" } });
  const f = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    const method = init?.method ?? "GET";
    const raw = init?.body;
    const body = typeof raw === "string" ? raw : raw instanceof Uint8Array ? Buffer.from(raw).toString("latin1") : "";
    if (url.startsWith("https://oauth2.googleapis.com/token")) {
      const p = new URLSearchParams(body);
      return p.get("grant_type") === "refresh_token" ? json({ access_token: "ACCESS" }) : json({ access_token: "ACCESS", refresh_token: "REFRESH", scope: DRIVE_SCOPE });
    }
    if (state.down) return json({ error: { message: "backend error" } }, 503);
    if (url.includes("/drive/v3/files?q=")) {
      const q = decodeURIComponent(new URL(url).searchParams.get("q") ?? "");
      const parent = /'([^']+)' in parents/.exec(q)![1]!;
      const mark = /value='([^']+)'/.exec(q)?.[1] ?? /name='([^']+)'/.exec(q)![1]!;
      const hit = folders.get(`${parent}|${mark}`);
      return json({ files: hit ? [{ id: hit.id }] : [] });
    }
    if (url.includes("/drive/v3/files?fields=id") && method === "POST") {
      const meta = JSON.parse(body) as { name: string; parents?: string[]; appProperties?: Record<string, string> };
      const parent = meta.parents?.[0] ?? "root";
      const id = `FOLDER-${folders.size + 1}`;
      folders.set(`${parent}|${meta.appProperties ? Object.values(meta.appProperties)[0] : meta.name}`, { id, name: meta.name, parent });
      return json({ id });
    }
    if (url.includes("/upload/drive/v3/files/") && method === "PATCH") {
      const id = decodeURIComponent(/\/files\/([^?]+)/.exec(url)![1]!);
      const file = files.get(id);
      if (!file) return json({ error: { message: "not found" } }, 404);
      file.bytes = body;
      state.patches++;
      return json({ id, webViewLink: `https://drive.google.com/${id}` });
    }
    if (url.includes("/upload/drive/v3/files")) {
      const meta = JSON.parse(/\r\n\r\n(\{.*?\})\r\n--/s.exec(body)![1]!) as { name: string; parents: string[] };
      const id = `FILE-${files.size + 1}`;
      files.set(id, { name: meta.name, parent: meta.parents[0]!, bytes: body });
      state.uploads++;
      return json({ id, webViewLink: `https://drive.google.com/${id}`, mimeType: "application/pdf" });
    }
    return json({ error: { message: `rota inesperada ${method} ${url}` } }, 500);
  }) as typeof fetch;
  const folderNamed = (name: string) => [...folders.values()].find((x) => x.name === name);
  return { f, folders, files, state, folderNamed };
}

describe("Google Drive — envio automático (pasta geral / cliente / processo)", () => {
  let A: Awaited<ReturnType<typeof makeOrgWithOwner>>;
  let clientId: string;
  let caseId: string;
  let secretCase: string;
  let oldDocId: string;
  const g = fakeDrive();

  beforeAll(async () => {
    process.env.CERT_ENCRYPTION_KEY = KEY;
    process.env.APP_URL = "https://app.exemplo.test";
    process.env.MFA_ENCRYPTION_KEY = Buffer.alloc(32, 9).toString("base64");
    A = await makeOrgWithOwner("drive-auto");
    const u = await db.user.findUniqueOrThrow({ where: { id: A.ctx.userId } });
    const s = await startEnrollment(u.id, u.email);
    await confirmEnrollment(u.id, totpCode(s.secret, totpStep()), META);

    clientId = (await createClient(A.ctx, clientBase("Maria Cliente", "529.982.247-25"))).id;
    caseId = (await createCase(A.ctx, { ...caseBase, title: "Ação de cobrança", number: "1003090-88.2018.8.26.0609", clientId })).id;
    secretCase = (await createCase(A.ctx, { ...caseBase, title: "Sigiloso", confidential: true })).id;
    // documento guardado ANTES de ligar o Drive: não vai sozinho
    oldDocId = (await uploadDocument(A.ctx, { clientId }, { name: "antigo.pdf", buffer: pdf("antigo") })).id;
    await new Promise((r) => setTimeout(r, 15));

    await saveDriveCredentials(A.ctx, { clientId: "1234567890-auto.apps.googleusercontent.com", clientSecret: SECRET, folderName: "LegalOS" });
    await finishDriveConnect(A.ctx, { state: makeState(A.ctx), code: "CODE" }, g.f);
    await setDriveEnabled(A.ctx, true);
  });

  it("documento novo do processo vai sozinho para LegalOS / Cliente / Processo; sigiloso não vai", async () => {
    const d = await uploadDocument(A.ctx, { caseId }, { name: "peticao.pdf", buffer: pdf("v1") });
    const s = await uploadDocument(A.ctx, { caseId: secretCase }, { name: "segredo.pdf", buffer: pdf("x") });
    const r = await runDriveAutoSync({ organizationId: A.org.id }, g.f);
    expect(r).toMatchObject({ sent: 1, failed: 0 });

    const link = await db.documentDriveLink.findUniqueOrThrow({ where: { documentId: d.id } });
    expect(link.sentById).toBeNull();
    const root = g.folderNamed("LegalOS")!;
    const client = g.folderNamed("Maria Cliente")!;
    const proc = g.folderNamed("1003090-88.2018.8.26.0609 - Ação de cobrança")!;
    expect(client.parent).toBe(root.id);
    expect(proc.parent).toBe(client.id);
    expect(g.files.get(link.driveFileId)!.parent).toBe(proc.id);
    expect(await db.documentDriveLink.findUnique({ where: { documentId: s.id } })).toBeNull();
    expect(await db.documentDriveLink.findUnique({ where: { documentId: oldDocId } })).toBeNull();

    // nada a fazer na segunda rodada (não duplica)
    expect(await runDriveAutoSync({ organizationId: A.org.id }, g.f)).toMatchObject({ claimed: 0 });
    expect(await db.documentDriveSync.count({ where: { organizationId: A.org.id } })).toBe(0);
  });

  it("nova versão troca o conteúdo do mesmo arquivo no Drive (mesmo link)", async () => {
    const d = await uploadDocument(A.ctx, { caseId }, { name: "contrato.pdf", buffer: pdf("c1") });
    await runDriveAutoSync({ organizationId: A.org.id }, g.f);
    const before = await db.documentDriveLink.findUniqueOrThrow({ where: { documentId: d.id } });
    await addDocumentVersion(A.ctx, d.id, { name: "contrato.pdf", buffer: pdf("c2-nova") });
    const r = await runDriveAutoSync({ organizationId: A.org.id }, g.f);
    expect(r).toMatchObject({ updated: 1, sent: 0 });
    const after = await db.documentDriveLink.findUniqueOrThrow({ where: { documentId: d.id } });
    expect(after.driveFileId).toBe(before.driveFileId);
    expect(after.sentVersion).toBe(2);
    expect(g.files.get(after.driveFileId)!.bytes).toContain("c2-nova");
  });

  it("envio manual usa a mesma pasta do processo (não cria outra)", async () => {
    const d = await uploadDocument(A.ctx, { caseId }, { name: "manual.pdf", buffer: pdf("m") });
    const foldersBefore = g.folders.size;
    await sendDocumentToDrive(A.ctx, d.id, {}, g.f);
    expect(g.folders.size).toBe(foldersBefore);
    expect(await runDriveAutoSync({ organizationId: A.org.id }, g.f)).toMatchObject({ claimed: 0 }); // já enviado na mão
  });

  it("Google fora do ar: tenta de novo depois, desiste após várias tentativas e volta para a fila quando pedido", async () => {
    const d = await uploadDocument(A.ctx, { clientId }, { name: "falha.pdf", buffer: pdf("f") });
    g.state.down = true;
    expect(await runDriveAutoSync({ organizationId: A.org.id }, g.f)).toMatchObject({ retrying: 1 });
    let row = await db.documentDriveSync.findUniqueOrThrow({ where: { documentId: d.id } });
    expect(row).toMatchObject({ status: "PENDING", attempts: 1 });
    expect(row.nextAttemptAt.getTime()).toBeGreaterThan(Date.now());
    expect(await runDriveAutoSync({ organizationId: A.org.id }, g.f)).toMatchObject({ claimed: 0 }); // ainda esperando

    await db.documentDriveSync.update({ where: { documentId: d.id }, data: { attempts: 7, nextAttemptAt: new Date(0) } });
    expect(await runDriveAutoSync({ organizationId: A.org.id }, g.f)).toMatchObject({ failed: 1 });
    row = await db.documentDriveSync.findUniqueOrThrow({ where: { documentId: d.id } });
    expect(row.status).toBe("FAILED");
    expect((await getDriveAutoSyncStatus(A.ctx)).failed).toBe(1);

    g.state.down = false;
    expect(await retryDriveFailures(A.ctx)).toBe(1);
    expect(await runDriveAutoSync({ organizationId: A.org.id }, g.f)).toMatchObject({ sent: 1 });
    const link = await db.documentDriveLink.findUniqueOrThrow({ where: { documentId: d.id } });
    expect(g.files.get(link.driveFileId)!.parent).toBe(g.folderNamed("Maria Cliente")!.id);
  });

  it("documentos antigos só vão quando o escritório pede; desligado não envia nada", async () => {
    expect((await getDriveAutoSyncStatus(A.ctx)).notSentOld).toBe(1);
    await setDriveAutoSync(A.ctx, false);
    await includeOldDocumentsInDrive(A.ctx);
    expect(await runDriveAutoSync({ organizationId: A.org.id }, g.f)).toMatchObject({ claimed: 0 });
    await setDriveAutoSync(A.ctx, true);
    expect(await runDriveAutoSync({ organizationId: A.org.id }, g.f)).toMatchObject({ sent: 1 });
    expect(await db.documentDriveLink.findUnique({ where: { documentId: oldDocId } })).not.toBeNull();
    expect(await getDriveAutoSyncStatus(A.ctx)).toMatchObject({ includesOld: true, pending: 0, failed: 0 });
  });
});
