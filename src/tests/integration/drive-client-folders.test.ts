import { beforeAll, describe, expect, it, vi } from "vitest";

const pendingAfter: (() => Promise<void>)[] = [];
vi.mock("next/server", async (load) => ({ ...(await load<typeof import("next/server")>()), after: (fn: () => Promise<void>) => void pendingAfter.push(fn) }));

import { db } from "@/lib/db/client";
import { sealBytes } from "@/lib/security/pfx";
import type { ClientInput } from "@/modules/clients/schemas";
import { createClient } from "@/server/services/client.service";
import { ensureClientDriveFolders, runDriveRoutine } from "@/server/services/google-drive.service";
import { makeOrgWithOwner } from "./helpers";

const KEY = Buffer.alloc(32, 3);
const person = (name: string, status: ClientInput["status"] = "ACTIVE"): ClientInput => ({
  type: "PERSON", status, name, tradeName: "", document: "", email: "", phone: "", birthDate: "", tags: "", notes: "", addressZip: "", addressStreet: "", addressNumber: "", addressComplement: "", addressDistrict: "", addressCity: "", addressState: "",
});

function fakeDrive() {
  const folders = new Map<string, { id: string; name: string }>();
  const state = { down: false, calls: 0 };
  const json = (o: unknown, status = 200) => new Response(JSON.stringify(o), { status, headers: { "Content-Type": "application/json" } });
  const f = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    state.calls++;
    if (url.startsWith("https://oauth2.googleapis.com/token")) return json({ access_token: "ACCESS" });
    if (state.down) return json({ error: { message: "backend error" } }, 503);
    if (url.includes("/drive/v3/files?q=")) {
      const q = decodeURIComponent(new URL(url).searchParams.get("q") ?? "");
      const mark = /value='([^']+)'/.exec(q)?.[1] ?? /name='([^']+)'/.exec(q)![1]!;
      const hit = folders.get(mark);
      return json({ files: hit ? [{ id: hit.id }] : [] });
    }
    if (url.includes("/drive/v3/files?fields=id") && init?.method === "POST") {
      const meta = JSON.parse(String(init.body)) as { name: string; appProperties?: Record<string, string> };
      const id = `FOLDER-${folders.size + 1}`;
      folders.set(meta.appProperties ? Object.values(meta.appProperties)[0]! : meta.name, { id, name: meta.name });
      return json({ id });
    }
    return json({ error: { message: `rota inesperada ${url}` } }, 500);
  }) as typeof fetch;
  const names = () => [...folders.values()].map((x) => x.name).sort();
  return { f, folders, state, names };
}

async function connect(organizationId: string) {
  await db.googleIntegration.create({ data: { organizationId, clientId: "id.apps.googleusercontent.com", clientSecretEnc: sealBytes(Buffer.from("segredo"), KEY), refreshTokenEnc: sealBytes(Buffer.from("REFRESH"), KEY), folderName: "LegalOS", enabled: true } });
}
const flushAfter = async () => { while (pendingAfter.length) await pendingAfter.shift()!(); };

describe("Google Drive — pasta de todo cliente ativo", () => {
  let A: Awaited<ReturnType<typeof makeOrgWithOwner>>;
  const g = fakeDrive();
  const folderOf = (clientId: string) => db.clientDriveFolder.findUnique({ where: { clientId } });

  beforeAll(async () => {
    process.env.CERT_ENCRYPTION_KEY = KEY.toString("base64");
    A = await makeOrgWithOwner("drive-pastas");
  });

  it("sem Drive conectado não faz nada", async () => {
    await createClient(A.ctx, person("Antes da Conexão"));
    pendingAfter.length = 0;
    expect(await ensureClientDriveFolders({ organizationId: A.org.id }, g.f)).toEqual({ folders: 0, folderFailures: 0 });
    expect(g.state.calls).toBe(0);
  });

  it("existentes em lotes, só ativos, sem repetir", async () => {
    await connect(A.org.id);
    await createClient(A.ctx, person("Segundo Ativo"));
    await createClient(A.ctx, person("Inativo", "INACTIVE"));
    const gone = await createClient(A.ctx, person("Excluído"));
    await db.client.update({ where: { id: gone.id }, data: { deletedAt: new Date() } });
    pendingAfter.length = 0;

    expect(await ensureClientDriveFolders({ organizationId: A.org.id, limit: 1 }, g.f)).toEqual({ folders: 1, folderFailures: 0 });
    expect(await ensureClientDriveFolders({ organizationId: A.org.id }, g.f)).toEqual({ folders: 1, folderFailures: 0 });
    expect(await ensureClientDriveFolders({ organizationId: A.org.id }, g.f)).toEqual({ folders: 0, folderFailures: 0 });
    expect(g.names()).toEqual(["Antes da Conexão", "LegalOS", "Segundo Ativo"]);
  });

  it("vínculo perdido no banco reaproveita a pasta do Drive", async () => {
    const c = await db.client.findFirstOrThrow({ where: { organizationId: A.org.id, name: "Segundo Ativo" } });
    const before = (await folderOf(c.id))!.folderId;
    await db.clientDriveFolder.delete({ where: { clientId: c.id } });
    await ensureClientDriveFolders({ organizationId: A.org.id }, g.f);
    expect((await folderOf(c.id))!.folderId).toBe(before);
    expect(g.folders.size).toBe(3);
  });

  it("cadastro novo cria a pasta depois da resposta; Google fora do ar não derruba o cadastro e o cron recupera", async () => {
    vi.stubGlobal("fetch", g.f);
    try {
      const ok = await createClient(A.ctx, person("Novo Cliente"));
      expect(await folderOf(ok.id)).toBeNull(); // não bloqueia o cadastro
      await flushAfter();
      expect(await folderOf(ok.id)).not.toBeNull();

      g.state.down = true;
      const bad = await createClient(A.ctx, person("Sem Google"));
      await expect(flushAfter()).resolves.toBeUndefined();
      expect(await folderOf(bad.id)).toBeNull();

      g.state.down = false;
      expect(await runDriveRoutine({}, g.f)).toMatchObject({ folders: 1, folderFailures: 0 });
      expect(await folderOf(bad.id)).not.toBeNull();
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
