import { randomUUID } from "node:crypto";
import fs from "node:fs";
import { beforeAll, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));

import { generate, OUTPUT } from "../../../scripts/mcp-catalogo";
import { handleRpc } from "@/lib/mcp/protocol";
import { db } from "@/lib/db/client";
import { CATALOG } from "@/server/mcp-completo/catalogo.gerado";
import { paramSchema, searchCatalog } from "@/server/mcp-completo";
import { setRuteFeature } from "@/server/services/rute-settings.service";
import type { ToolScope } from "@/server/services/rute-tools.service";
import { addMember, makeOrgWithOwner } from "./helpers";

type Res = { content: { type: string; text?: string; resource?: { blob: string; mimeType: string } }[]; isError: boolean; _meta: Record<string, unknown> };
type Org = Awaited<ReturnType<typeof makeOrgWithOwner>>;

describe("MCP completo", () => {
  let a: Org;
  let b: Org;
  const principal = (ctx: Org["ctx"], scopes: ToolScope[] = ["read", "execute"], kind: "OAUTH" | "KEY" = "OAUTH") => ({ id: randomUUID(), kind, connection: "Claude", scopes: new Set(scopes), ctx });
  const call = async (pr: ReturnType<typeof principal>, name: string, args: Record<string, unknown>) => {
    const r = await handleRpc(pr, { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } });
    return r!.result as Res;
  };
  const exec = (pr: ReturnType<typeof principal>, funcao: string, argumentos: unknown, extra: Record<string, unknown> = {}) => call(pr, "legalos_executar", { funcao, argumentos, idempotencyKey: randomUUID(), ...extra });
  const text = (r: Res) => r.content[0]!.text!;
  const task = (title: string) => ({ input: { title, description: "", status: "TODO", priority: "NORMAL", dueDate: "", assigneeId: "", caseId: "", clientId: "" } });

  beforeAll(async () => {
    a = await makeOrgWithOwner("mcp-completo-a");
    b = await makeOrgWithOwner("mcp-completo-b");
    await setRuteFeature(a.ctx, "mcp", true, { consent: true });
    await setRuteFeature(b.ctx, "mcp", true, { consent: true });
  });

  it("o catálogo gerado está em dia com o código do site (rode npm run mcp:catalogo)", () => {
    expect(fs.readFileSync(OUTPUT, "utf8")).toBe(generate().content);
  }, 180_000);

  it("nenhum id repetido; toda função carrega e descreve os argumentos", async () => {
    expect(new Set(CATALOG.map((e) => e.id)).size).toBe(CATALOG.length);
    for (const e of CATALOG) {
      expect(typeof (await e.load()), e.id).toBe("function");
      for (const p of e.params ?? []) await paramSchema(p);
    }
  }, 180_000);

  it("não expõe senha, cofre, chaves de API, plataforma nem aprovação de proposta", () => {
    const ids = CATALOG.map((e) => e.id).join(" ");
    expect(ids).not.toMatch(/password|vault|apiKey|api-keys|webhooks\.|platform|approveProposal|decideProposal|\.auth\.|\.account\./i);
  });

  it("só conexão OAuth que marcou executar vê as quatro ferramentas", async () => {
    const names = async (pr: ReturnType<typeof principal>) => ((await handleRpc(pr, { jsonrpc: "2.0", id: 1, method: "tools/list" }))!.result as { tools: { name: string }[] }).tools.map((t) => t.name).filter((n) => n.startsWith("legalos_"));
    expect(await names(principal(a.ctx))).toHaveLength(4);
    expect(await names(principal(a.ctx, ["read", "propose"]))).toEqual([]);
    expect(await names(principal(a.ctx, ["read", "execute"], "KEY"))).toEqual([]);
  });

  it("busca em português acha as funções", () => {
    const top = (q: string) => searchCatalog(principal(a.ctx), q).slice(0, 25).map((e) => e.id);
    expect(top("excluir tarefa")).toContain("acao.tasks.deleteTask");
    expect(top("criar cliente")).toContain("acao.clients.createClient");
    expect(top("enviar mensagem whatsapp")).toContain("acao.whatsapp.sendMessage");
  });

  it("cria, lê, exige confirmação para excluir e exclui, como no site", async () => {
    const pr = principal(a.ctx);
    const made = await exec(pr, "acao.tasks.createTask", task("Tarefa pelo MCP"));
    expect(made.isError, text(made)).toBe(false);
    const row = await db.task.findFirstOrThrow({ where: { organizationId: a.ctx.organizationId, title: "Tarefa pelo MCP" } });

    const no = await exec(pr, "acao.tasks.deleteTask", { id: row.id });
    expect(no._meta["legalos/error-code"]).toBe("confirmation_required");
    const yes = await exec(pr, "acao.tasks.deleteTask", { id: row.id }, { confirmar: true });
    expect(yes.isError, text(yes)).toBe(false);
    expect(await db.task.count({ where: { id: row.id, deletedAt: null } })).toBe(0);
  });

  it("a mesma chave não grava duas vezes", async () => {
    const pr = principal(a.ctx);
    const args = { funcao: "acao.tasks.createTask", argumentos: task("Uma vez só"), idempotencyKey: randomUUID() };
    await call(pr, "legalos_executar", args);
    const again = await call(pr, "legalos_executar", args);
    expect(again._meta["legalos/replayed"]).toBe(true);
    expect(await db.task.count({ where: { organizationId: a.ctx.organizationId, title: "Uma vez só" } })).toBe(1);
  });

  it("um escritório não alcança o outro", async () => {
    await exec(principal(a.ctx), "acao.tasks.createTask", task("Só do A"));
    const row = await db.task.findFirstOrThrow({ where: { organizationId: a.ctx.organizationId, title: "Só do A" } });
    const r = await exec(principal(b.ctx), "acao.tasks.deleteTask", { id: row.id }, { confirmar: true });
    expect(r.isError).toBe(true);
    expect(await db.task.count({ where: { id: row.id, deletedAt: null } })).toBe(1);
  });

  it("respeita a permissão do cargo", async () => {
    const member = await addMember(a.ctx.organizationId, "FINANCE");
    await exec(principal(a.ctx), "acao.tasks.createTask", task("Do sócio"));
    const row = await db.task.findFirstOrThrow({ where: { organizationId: a.ctx.organizationId, title: "Do sócio" } });
    expect(member.ctx.permissions.has("tasks:write")).toBe(false);
    const r = await exec(principal(member.ctx), "acao.tasks.deleteTask", { id: row.id }, { confirmar: true });
    expect(r.isError).toBe(true);
    expect(await db.task.count({ where: { id: row.id, deletedAt: null } })).toBe(1);
  });

  it("consulta um serviço usado pelas telas e exporta planilha pela rota", async () => {
    const pr = principal(a.ctx);
    const found = searchCatalog(pr, "listar tarefas").find((e) => e.id === "consulta.task.listTasks");
    expect(found).toBeTruthy();
    const read = await call(pr, "legalos_consultar", { funcao: "consulta.task.listTasks", argumentos: {} });
    expect(read.isError, text(read)).toBe(false);
    const file = await call(pr, "legalos_consultar", { funcao: "rota.GET/api/export", argumentos: { query: { tipo: "clientes", formato: "csv" } } });
    expect(file.isError, text(file)).toBe(false);
    const xlsx = await call(pr, "legalos_consultar", { funcao: "rota.GET/api/export", argumentos: { query: { tipo: "clientes" } } });
    expect(Buffer.from(xlsx.content[1]!.resource!.blob, "base64").subarray(0, 2).toString()).toBe("PK");
  });
});
