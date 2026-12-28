import { beforeAll, describe, expect, it } from "vitest";
// @ts-expect-error módulo .mjs sem declaração de tipos
import { criarDossie } from "../../../primarios/dossie.mjs";
import { db } from "@/lib/db/client";
import { DRIVE_SCOPE } from "@/lib/google/drive";
import { ForbiddenError, NotFoundError } from "@/lib/permissions/check";
import { totpCode, totpStep } from "@/lib/security/totp";
import { createCase } from "@/server/services/case.service";
import { buildDossier } from "@/server/services/dossier.service";
import { sendDossierToDrive } from "@/server/services/dossier-drive.service";
import { getDossierLoadStatus, runDossierLoad, runDossierRefresh, setDossierLoad } from "@/server/services/dossier-load.service";
import { finishDriveConnect, makeState, saveDriveCredentials, setDriveEnabled } from "@/server/services/google-drive.service";
import { confirmEnrollment, startEnrollment } from "@/server/services/mfa.service";
import { META, addMember, makeOrgWithOwner } from "./helpers";

const base = { number: "", legacyNumber: "", title: "Caso", area: "", court: "", courtUnit: "", courtState: "", subject: "", claimValue: "", status: "ACTIVE" as const, phase: "", distributedAt: "", confidential: false, notes: "", responsibleId: "", clientId: "", clientRole: "PLAINTIFF" as const };

/** Drive falso: pastas por pai + marca, arquivos com conteúdo. */
function fakeDrive() {
  const folders = new Map<string, string>();
  const folderNames = new Map<string, string>();
  const files = new Map<string, { name: string; parent: string; body: string; trashed: boolean }>();
  const state = { writes: 0 };
  const json = (o: unknown, status = 200) => new Response(JSON.stringify(o), { status, headers: { "Content-Type": "application/json" } });
  const f = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    const method = init?.method ?? "GET";
    const raw = init?.body;
    const body = typeof raw === "string" ? raw : raw instanceof Uint8Array ? Buffer.from(raw).toString("utf8") : String(raw ?? "");
    if (url.startsWith("https://oauth2.googleapis.com/token")) return new URLSearchParams(body).get("grant_type") === "refresh_token" ? json({ access_token: "A" }) : json({ access_token: "A", refresh_token: "R", scope: DRIVE_SCOPE });
    if (url.includes("/drive/v3/files?q=")) {
      const q = decodeURIComponent(new URL(url).searchParams.get("q") ?? "");
      const hit = folders.get(`${/'([^']+)' in parents/.exec(q)?.[1] ?? "root"}|${/value='([^']+)'/.exec(q)?.[1] ?? /name='([^']+)'/.exec(q)![1]}`);
      return json({ files: hit ? [{ id: hit }] : [] });
    }
    if (url.includes("/drive/v3/files?fields=id") && method === "POST") {
      const meta = JSON.parse(body) as { name: string; parents?: string[]; appProperties?: Record<string, string> };
      const id = `FOLDER-${folders.size + 1}`;
      folders.set(`${meta.parents?.[0] ?? "root"}|${meta.appProperties ? Object.values(meta.appProperties)[0] : meta.name}`, id);
      folderNames.set(id, meta.name);
      return json({ id });
    }
    if (url.includes("/upload/drive/v3/files/") && method === "PATCH") {
      const id = /\/files\/([^?]+)/.exec(url)![1]!;
      files.get(id)!.body = `--x\r\nContent-Type: text/markdown\r\n\r\n${body}\r\n--x--`;
      state.writes++;
      return json({ id });
    }
    if (url.includes("/upload/drive/v3/files")) {
      const id = `FILE-${files.size + 1}`;
      const meta = JSON.parse(/\r\n\r\n(\{.*?\})\r\n--/s.exec(body)![1]!) as { name: string; parents: string[] };
      files.set(id, { name: meta.name, parent: meta.parents[0]!, body, trashed: false });
      state.writes++;
      return json({ id });
    }
    if (method === "PATCH") {
      const file = files.get(/\/files\/([^?]+)/.exec(url)![1]!);
      if (file) file.trashed = true; // pasta: os arquivos dela já foram um a um
      return json({});
    }
    return json({ error: { message: `rota inesperada ${method} ${url}` } }, 500);
  }) as typeof fetch;
  const live = () => [...files.values()].filter((x) => !x.trashed);
  // o mesmo Drive visto pelo leitor: lista os filhos de uma pasta e baixa o texto gravado
  const reader = (async (input: string | URL | Request) => {
    const url = new URL(String(input));
    if (url.hostname === "oauth2.googleapis.com") return json({ access_token: "A" });
    if (url.searchParams.get("alt") === "media") return new Response(/\r\n\r\n([\s\S]*)\r\n--/.exec(files.get(url.pathname.split("/").pop()!)!.body.split(/Content-Type: text\/\w+/)[1]!)![1]!);
    const parent = /'([^']+)' in parents/.exec(url.searchParams.get("q")!)![1]!;
    const sub = [...folders].filter(([k]) => k.startsWith(`${parent}|`)).map(([, id]) => ({ id, name: folderNames.get(id), mimeType: "application/vnd.google-apps.folder" }));
    const inside = [...files].filter(([, x]) => x.parent === parent && !x.trashed).map(([id, x]) => ({ id, name: x.name, mimeType: "text/markdown" }));
    return json({ files: [...sub, ...inside].sort((a, b) => a.name!.localeCompare(b.name!)) });
  }) as typeof fetch;
  return { f, files, state, live, reader };
}

describe("dossiê do cliente no Drive", () => {
  let A: Awaited<ReturnType<typeof makeOrgWithOwner>>;
  let B: Awaited<ReturnType<typeof makeOrgWithOwner>>;
  let clientId: string;
  let open: string;
  const drive = fakeDrive();

  beforeAll(async () => {
    process.env.CERT_ENCRYPTION_KEY = Buffer.alloc(32, 3).toString("base64");
    process.env.MFA_ENCRYPTION_KEY = Buffer.alloc(32, 9).toString("base64");
    A = await makeOrgWithOwner("dossie-a");
    B = await makeOrgWithOwner("dossie-b");
    const s = await startEnrollment(A.owner.id, A.owner.email);
    await confirmEnrollment(A.owner.id, totpCode(s.secret, totpStep()), META);
    await saveDriveCredentials(A.ctx, { clientId: "cliente.apps.googleusercontent.com", clientSecret: "segredo-de-teste" });
    await finishDriveConnect(A.ctx, { state: makeState(A.ctx), code: "c" }, drive.f);
    await setDriveEnabled(A.ctx, true);
    clientId = (await db.client.create({ data: { organizationId: A.org.id, type: "PERSON", name: "Cliente Dossiê", document: "52998224725", birthDate: new Date("1980-05-10") } })).id;
    open = (await createCase(A.ctx, { ...base, title: "Aberto ao dossiê", clientId })).id;
    const secret = (await createCase(A.ctx, { ...base, title: "Segredo de justiça", confidential: true, clientId })).id;
    const account = await db.whatsappAccount.create({ data: { organizationId: A.org.id, label: "t", phoneNumberId: "9922", tokenEnc: "TESTE" } });
    const chat = async (waId: string, caseId: string | null, body: string) => {
      const c = await db.whatsappConversation.create({ data: { organizationId: A.org.id, accountId: account.id, waId, clientId, caseId } });
      await db.whatsappMessage.create({ data: { organizationId: A.org.id, conversationId: c.id, direction: "IN", type: "text", status: "RECEIVED", body, createdAt: new Date("2026-03-10T15:00:00Z") } });
    };
    await chat("5511911110001", null, "mensagem comum");
    await chat("5511911110002", secret, "mensagem sigilosa");
    // banco compartilhado: a conta de WhatsApp e o Drive de mentira não podem sobrar para os outros testes
    return async () => {
      await db.whatsappAccount.deleteMany({ where: { organizationId: A.org.id } });
      await db.googleIntegration.deleteMany({ where: { organizationId: A.org.id } });
    };
  });

  it("monta sem processo sigiloso nem conversa ligada a ele, e só para o dono", async () => {
    const { files } = await buildDossier(A.ctx, clientId);
    const all = files.map((x) => `${x.path}\n${x.content}`).join("\n");
    expect(all).toContain("mensagem comum");
    expect(all).toContain("10/05/1980");
    expect(all).not.toContain("Segredo de justiça");
    expect(all).not.toContain("mensagem sigilosa");
    expect(files.map((x) => x.path)).toEqual(expect.arrayContaining(["00 Situação atual.md", "01 Cadastro.md", "03 Conversas/2026-03.md", "Processos/Aberto ao dossiê/Resumo.md", "dados/cliente.json"]));
    const lawyer = await addMember(A.org.id, "LAWYER", "dossie-adv");
    await expect(buildDossier(lawyer.ctx, clientId)).rejects.toBeInstanceOf(ForbiddenError);
    await expect(buildDossier(B.ctx, clientId)).rejects.toBeInstanceOf(NotFoundError);
  });

  it("grava uma vez, só atualiza o que mudou e tira do Drive o que virou sigiloso", async () => {
    const first = await sendDossierToDrive(A.ctx, clientId, drive.f);
    expect(first.written).toBeGreaterThan(5);
    expect(drive.live().some((x) => x.name === "índice")).toBe(true);
    const writes = drive.state.writes;
    const again = await sendDossierToDrive(A.ctx, clientId, drive.f);
    expect(again).toMatchObject({ written: 0, removed: 0 });
    expect(drive.state.writes).toBe(writes);
    await db.case.update({ where: { id: open }, data: { confidential: true } });
    const after = await sendDossierToDrive(A.ctx, clientId, drive.f);
    expect(after.removed).toBeGreaterThanOrEqual(4);
    expect(drive.live().some((x) => x.body.includes("Aberto ao dossiê"))).toBe(false);
  });

  it("o segundo MCP lê o que o LegalOS gravou", async () => {
    await db.case.update({ where: { id: open }, data: { confidential: false } });
    await sendDossierToDrive(A.ctx, clientId, drive.f);
    const rootId = [...drive.files.values()].find((x) => x.name === "índice")!.parent;
    const reader = criarDossie({ clientId: "c", clientSecret: "s", pasta: rootId, refreshToken: () => "R" }, drive.reader);
    const found = JSON.parse(await reader.chamar("clientes_buscar", { consulta: "dossie" })) as { clientes: { cliente_id: string; documento: string }[] };
    expect(found.clientes).toHaveLength(1);
    const id = found.clientes[0]!.cliente_id;
    expect(await reader.chamar("cliente_situacao", { cliente_id: id })).toContain("Aberto ao dossiê");
    expect(JSON.parse(await reader.chamar("cliente_processos", { cliente_id: id }))).toEqual({ processos: ["Aberto ao dossiê"] });
    expect(await reader.chamar("processo_ler", { cliente_id: id, processo: "Aberto ao dossiê", parte: "historico" })).toContain("Histórico — Aberto ao dossiê");
    const talk = await reader.chamar("cliente_conversas", { cliente_id: id });
    expect(talk).toContain("mensagem comum");
    expect(talk).not.toContain("mensagem sigilosa");
    await expect(reader.chamar("cliente_situacao", { cliente_id: rootId })).rejects.toThrow("fora do índice");
  });

  it("carga em lotes: só quando o dono manda, aos poucos, e para se o Google pedir", async () => {
    for (const name of ["Antigo 1", "Antigo 2", "Antigo 3"]) await db.client.create({ data: { organizationId: A.org.id, type: "PERSON", name } });
    expect(await runDossierLoad({}, drive.f)).toEqual({ dossiers: 0, dossierFailures: 0 });
    const lawyer = await addMember(A.org.id, "LAWYER", "dossie-adv2");
    await expect(setDossierLoad(lawyer.ctx, true)).rejects.toBeInstanceOf(ForbiddenError);
    await setDossierLoad(A.ctx, true);

    // Google pedindo para diminuir: nada conta como falha e a próxima rodada espera
    const busy = (async (input: string | URL | Request, init?: RequestInit) => String(input).includes("oauth2") ? drive.f(input, init) : new Response(JSON.stringify({ error: { errors: [{ reason: "userRateLimitExceeded" }] } }), { status: 403 })) as typeof fetch;
    expect(await runDossierLoad({}, busy)).toEqual({ dossiers: 0, dossierFailures: 0 });
    expect(await runDossierLoad({}, drive.f)).toEqual({ dossiers: 0, dossierFailures: 0 });
    await db.googleIntegration.update({ where: { organizationId: A.org.id }, data: { dossierLoadUntil: null } });

    expect(await runDossierLoad({ limit: 2 }, drive.f)).toEqual({ dossiers: 2, dossierFailures: 0 });
    expect(await getDossierLoadStatus(A.ctx)).toMatchObject({ on: true, total: 4, done: 3 });
    expect(await runDossierLoad({ limit: 2 }, drive.f)).toEqual({ dossiers: 1, dossierFailures: 0 });
    expect(await runDossierLoad({ limit: 2 }, drive.f)).toEqual({ dossiers: 0, dossierFailures: 0 });

    // um cliente que falha espera a vez sem travar os outros
    await db.client.create({ data: { organizationId: A.org.id, type: "PERSON", name: "Falha" } });
    const broken = (async (input: string | URL | Request, init?: RequestInit) => String(input).includes("/upload/") ? new Response("{}", { status: 500 }) : drive.f(input, init)) as typeof fetch;
    expect(await runDossierLoad({}, broken)).toEqual({ dossiers: 0, dossierFailures: 1 });
    expect(await runDossierLoad({}, drive.f)).toEqual({ dossiers: 0, dossierFailures: 0 });
    await setDossierLoad(A.ctx, false);
  });

  it("quem já tem dossiê se atualiza sozinho: sigilo novo sai do Drive e cliente excluído também", async () => {
    await db.dossierFailure.deleteMany({ where: { organizationId: A.org.id } });
    await sendDossierToDrive(A.ctx, clientId, drive.f);
    await db.dossierFile.updateMany({ where: { organizationId: A.org.id, path: "." }, data: { updatedAt: new Date() } });
    expect(await runDossierRefresh({}, drive.f)).toEqual({ dossiersUpdated: 0, dossierRefreshFailures: 0 });
    await db.case.update({ where: { id: open }, data: { confidential: true } });
    expect(await runDossierRefresh({}, drive.f)).toEqual({ dossiersUpdated: 1, dossierRefreshFailures: 0 });
    expect(drive.live().some((x) => x.body.includes("Aberto ao dossiê"))).toBe(false);
    await db.client.update({ where: { id: clientId }, data: { deletedAt: new Date() } });
    expect(await runDossierRefresh({}, drive.f)).toMatchObject({ dossiersUpdated: 1 });
    expect(await db.dossierFile.count({ where: { organizationId: A.org.id, clientId } })).toBe(0);
    expect(drive.live().find((x) => x.name === "índice")!.body).not.toContain("Cliente Dossiê");
  });
});
