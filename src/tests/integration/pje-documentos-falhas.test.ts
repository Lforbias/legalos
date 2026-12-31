import { describe, expect, it } from "vitest";
import { KzApiError, type KzClient } from "@/lib/robots/pje/kz-api";
import { PJE_TARGETS } from "@/lib/robots/pje/targets";
import { db } from "@/lib/db/client";
import { syncPjeKzAcervo } from "@/server/robots/pje-kz-sync";
import { makeOrgWithOwner } from "./helpers";

const CNJ = "0011883-97.2023.5.15.0032";
const target = PJE_TARGETS.find((t) => t.key === "trt15-1g")!;
const timeline = Array.from({ length: 8 }, (_, i) => ({ id: i + 1, documento: true, tipo: "Petição", titulo: "Petição", data: `2026-01-0${8 - i}T10:00:00`, infoExpedientes: { expediente: false, expedienteAberto: false } }));

describe("PJe: documentos que falham", () => {
  it("diz o motivo, para de insistir após falhas seguidas e depois tenta os que ficaram para trás", async () => {
    const A = await makeOrgWithOwner("pje-falhas");
    let asked: number[] = [];
    let down = true;
    const client = {
      json: async (path: string) => {
        if (path.includes("/paineladvogado/")) return new URL(path, "http://x").searchParams.get("tipoPainelAdvogado") === "1" ? { resultado: [{ id: 5, numeroProcesso: CNJ }], totalRegistros: 1 } : { resultado: [], totalRegistros: 0 };
        if (path.includes("/partes")) return {};
        if (path.includes("/timeline")) return timeline;
        return { numero: CNJ };
      },
      binary: async (path: string) => {
        asked.push(Number(/documentos\/id\/(\d+)/.exec(path)![1]));
        return down ? { ok: false, reason: "HTTP", detail: "HTTP 500" } : { ok: true, bytes: Buffer.from("PK\u0003\u0004conteudo"), contentType: "application/zip" };
      },
    } as unknown as KzClient;
    const run = () => syncPjeKzAcervo({ http: { client, painelUserId: 1 }, mode: "full", target, access: { id: "00000000-0000-4000-8000-000000000001", organizationId: A.org.id, userId: A.ctx.userId, target: target.key }, ctx: A.ctx, jobId: "j", onProgress: async () => undefined });

    const first = await run();
    expect(asked).toEqual([1, 2, 3, 4, 5]);
    expect(first.message).toContain("HTTP 500: 5");

    asked = [];
    down = false;
    expect((await run()).newDocuments).toBe(8);
    expect(asked.slice(0, 3)).toEqual([6, 7, 8]);
    expect(await db.document.count({ where: { organizationId: A.org.id } })).toBe(8);
  });

  it("bloqueio do firewall no download não conta tentativa e encerra o lote; página de entrada sem tipo não vira documento", async () => {
    const A = await makeOrgWithOwner("pje-firewall");
    let asked = 0;
    let answer: "firewall" | "login" = "firewall";
    const client = {
      json: async (path: string) => {
        if (path.includes("/paineladvogado/")) return new URL(path, "http://x").searchParams.get("tipoPainelAdvogado") === "1" ? { resultado: [{ id: 5, numeroProcesso: CNJ }], totalRegistros: 1 } : { resultado: [], totalRegistros: 0 };
        if (path.includes("/partes")) return {};
        if (path.includes("/timeline")) return timeline;
        return { numero: CNJ };
      },
      binary: async () => {
        asked++;
        if (answer === "firewall") throw new KzApiError("O firewall do tribunal bloqueou o acesso (HTTP 403).", 403, true);
        return { ok: true, bytes: Buffer.from('<form><input type="password"></form>'), contentType: "application/octet-stream" };
      },
    } as unknown as KzClient;
    const run = () => syncPjeKzAcervo({ http: { client, painelUserId: 1 }, mode: "full", target, access: { id: "00000000-0000-4000-8000-000000000002", organizationId: A.org.id, userId: A.ctx.userId, target: target.key }, ctx: A.ctx, jobId: "f", onProgress: async () => undefined });

    for (let i = 0; i < 6; i++) await run();
    expect(asked).toBe(6); // um pedido por rodada
    expect((await run()).message).toContain("firewall do tribunal");

    answer = "login";
    const out = await run();
    expect(out.newDocuments).toBe(0);
    expect(out.status).toBe("partial");
    expect(await db.document.count({ where: { organizationId: A.org.id } })).toBe(0);
  });
});
