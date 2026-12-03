import { beforeAll, describe, expect, it } from "vitest";
import { db } from "@/lib/db/client";
import { ALL_PERMISSIONS } from "@/lib/permissions/catalog";
import { handleRpc } from "@/lib/mcp/protocol";
import { executeSectorTool } from "@/server/agents/gateway/executor";
import { callMetaTool } from "@/server/agents/gateway/meta-tools";
import { GATEWAY_EXCLUDED, SECTORS, TOOL_SECTOR } from "@/server/agents/registry/sectors";
import { listSectors, listSectorTools } from "@/server/agents/registry/sector-registry";
import { SECTOR_KEYS, type GatewaySession } from "@/server/agents/registry/types";
import type { TenantContext } from "@/server/context";
import { rejectProposal } from "@/server/services/rute-proposal.service";
import { setRuteFeature } from "@/server/services/rute-settings.service";
import { toolList } from "@/server/services/rute-tools.service";
import { makeOrgWithOwner } from "./helpers";

const CNJ = "0001234-37.2025.8.26.0100";
const caseBase = { number: "", legacyNumber: "", title: "Caso", area: "", court: "TJSP", courtUnit: "", courtState: "", subject: "", claimValue: "", status: "ACTIVE", phase: "", distributedAt: "", confidential: false, notes: "", responsibleId: "", clientId: "", clientRole: "PLAINTIFF" };
const session = (tenant: TenantContext, scopes: ("read" | "propose" | "execute")[] = ["read", "propose"]): GatewaySession => ({
  tenant, channel: "MCP", connection: "Teste gateway", provider: "TESTE", principalId: "test-principal", scopes: new Set(scopes),
});

describe("MCP Central — registro, executor e trace", () => {
  let A: Awaited<ReturnType<typeof makeOrgWithOwner>>;
  let B: Awaited<ReturnType<typeof makeOrgWithOwner>>;
  beforeAll(async () => {
    A = await makeOrgWithOwner("gateway-a");
    B = await makeOrgWithOwner("gateway-b");
    for (const o of [A, B]) {
      await setRuteFeature(o.ctx, "mcp", true, { consent: true });
      await setRuteFeature(o.ctx, "proposals", true);
    }
  });

  describe("registro", () => {
    it("define os 19 setores, todos com chave válida", () => {
      expect(SECTOR_KEYS).toHaveLength(19);
      expect(SECTORS.map((s) => s.key)).toEqual([...SECTOR_KEYS]);
      for (const sector of Object.values(TOOL_SECTOR)) expect(SECTOR_KEYS).toContain(sector);
    });

    it("toda ferramenta de leitura ou proposta do catálogo tem setor (nenhuma fica invisível por esquecimento)", () => {
      const all = { ...A.ctx, permissions: new Set(ALL_PERMISSIONS) } as TenantContext;
      const unmapped = toolList(all, new Set(["read", "propose"] as const)).filter((t) => !GATEWAY_EXCLUDED.has(t.name) && !TOOL_SECTOR[t.name]).map((t) => t.name);
      expect(unmapped).toEqual([]);
    });

    it("nunca expõe ferramentas de gravação direta (execute) nem a lista única", () => {
      const s = session(A.ctx, ["read", "propose", "execute"]);
      const names = listSectors(s).flatMap((x) => listSectorTools(s, x.key)).map((t) => t.name);
      expect(names.length).toBeGreaterThan(50);
      expect(names).not.toContain("criar_cliente");
      expect(names).not.toContain("capacidades");
      const writes = listSectors(s).flatMap((x) => listSectorTools(s, x.key)).filter((t) => t.policy === "stage_for_approval");
      expect(writes.every((t) => t.name.startsWith("propor_"))).toBe(true);
    });

    it("filtra setores pelo perfil e pelos escopos da conexão", () => {
      const limited = { ...A.ctx, isOwner: false, permissions: new Set(["ai:use", "clients:read"]) } as TenantContext;
      const keys = listSectors(session(limited)).map((s) => s.key);
      expect(keys).toContain("clientes_partes");
      expect(keys).not.toContain("financeiro_honorarios");
      expect(() => listSectorTools(session(limited), "financeiro_honorarios")).toThrow();
      const readOnly = session(A.ctx, ["read"]);
      expect(listSectors(readOnly).every((s) => s.writes === 0)).toBe(true);
    });
  });

  describe("executor", () => {
    it("leitura (auto) executa, abre trace, grava passo e AiToolLog com o mesmo trace_id", async () => {
      await db.client.create({ data: { organizationId: A.org.id, name: "Maria Gateway", type: "PERSON" } });
      const r = await executeSectorTool(session(A.ctx), { sector: "clientes_partes", tool: "buscar_clientes", args: { q: "Gateway" } });
      expect(r.status).toBe("DONE");
      expect(r.traceId).toBeTruthy();
      expect(r.text).toContain("Maria Gateway");
      const step = await db.agentStep.findFirstOrThrow({ where: { runId: r.traceId! } });
      expect(step).toMatchObject({ seq: 1, sector: "clientes_partes", tool: "buscar_clientes", policy: "auto", status: "DONE" });
      expect(await db.aiToolLog.count({ where: { organizationId: A.org.id, traceId: r.traceId } })).toBe(1);
    });

    it("ferramenta no setor errado é recusada", async () => {
      const r = await executeSectorTool(session(A.ctx), { sector: "financeiro_honorarios", tool: "buscar_clientes", args: {} });
      expect(r).toMatchObject({ status: "ERROR", code: "not_found" });
    });

    it("rejeita escritório ou pessoa vindos dos argumentos", async () => {
      const r = await executeSectorTool(session(A.ctx), { sector: "clientes_partes", tool: "buscar_clientes", args: { q: "x", organizationId: B.org.id } });
      expect(r).toMatchObject({ status: "ERROR", code: "identity_argument_rejected" });
    });

    it("trace de outro escritório ou de outra pessoa não pode ser continuado", async () => {
      const mine = await executeSectorTool(session(A.ctx), { sector: "clientes_partes", tool: "buscar_clientes", args: {} });
      const other = await executeSectorTool(session(B.ctx), { sector: "clientes_partes", tool: "buscar_clientes", args: {}, traceId: mine.traceId });
      expect(other).toMatchObject({ status: "ERROR", code: "trace_not_found" });
      const bogus = await executeSectorTool(session(A.ctx), { sector: "clientes_partes", tool: "buscar_clientes", args: {}, traceId: "nao-e-uuid" });
      expect(bogus.code).toBe("trace_not_found");
    });

    it("escrita vira proposta PENDING com trace; chave natural (CNJ) deduplica entre cadeias e conflita com outros dados", async () => {
      const args = { ...caseBase, title: "Processo do gateway", number: CNJ };
      const first = await executeSectorTool(session(A.ctx), { sector: "processos_casos", tool: "propor_processo", args });
      expect(first.status).toBe("PENDING_APPROVAL");
      const proposalId = first.ids.proposalId!;
      expect(proposalId).toBeTruthy();
      expect(await db.aiProposal.findUniqueOrThrow({ where: { id: proposalId } })).toMatchObject({ status: "PENDING", traceId: first.traceId });
      expect(await db.case.count({ where: { organizationId: A.org.id, title: "Processo do gateway" } })).toBe(0);

      // Outra cadeia, mesmos dados: devolve a mesma proposta sem criar outra.
      const same = await executeSectorTool(session(A.ctx), { sector: "processos_casos", tool: "propor_processo", args });
      expect(same).toMatchObject({ status: "REPLAYED", ids: { proposalId } });
      // Mesmo CNJ sem máscara ou com outro título: mesma chave natural, outros argumentos → conflito, nunca segunda proposta.
      for (const variant of [{ ...args, number: CNJ.replace(/\D/g, "") }, { ...args, title: "Outro título" }]) {
        const r = await executeSectorTool(session(A.ctx), { sector: "processos_casos", tool: "propor_processo", args: variant });
        expect(r).toMatchObject({ status: "ERROR", code: "idempotency_conflict" });
      }
      expect(await db.aiProposal.count({ where: { organizationId: A.org.id, kind: "CASE_CREATE", status: "PENDING" } })).toBe(1);

      // A chave é do escritório: outro escritório propõe normalmente.
      const otherOrg = await executeSectorTool(session(B.ctx), { sector: "processos_casos", tool: "propor_processo", args });
      expect(otherOrg.status).toBe("PENDING_APPROVAL");

      // Recusada a proposta, a mesma operação pode ser proposta de novo.
      await rejectProposal(A.ctx, proposalId, "teste");
      const retry = await executeSectorTool(session(A.ctx), { sector: "processos_casos", tool: "propor_processo", args });
      expect(retry.status).toBe("PENDING_APPROVAL");
      expect(retry.ids.proposalId).not.toBe(proposalId);
    });

    it("sem chave natural, a mesma escrita repetida pela mesma pessoa não duplica a proposta", async () => {
      const args = { title: "Tarefa do gateway sem chave" };
      const a = await executeSectorTool(session(A.ctx), { sector: "prazos_tarefas_agenda", tool: "propor_tarefa", args });
      const b = await executeSectorTool(session(A.ctx), { sector: "prazos_tarefas_agenda", tool: "propor_tarefa", args, traceId: a.traceId });
      expect(a.status).toBe("PENDING_APPROVAL");
      expect(b).toMatchObject({ status: "REPLAYED", ids: { proposalId: a.ids.proposalId } });
      const steps = await db.agentStep.findMany({ where: { runId: a.traceId! }, orderBy: { seq: "asc" } });
      expect(steps.map((s) => [s.seq, s.status])).toEqual([[1, "PENDING_APPROVAL"], [2, "REPLAYED"]]);
      expect(await db.agentRun.findUniqueOrThrow({ where: { id: a.traceId! } })).toMatchObject({ state: "WAITING_APPROVAL" });
    });

    it("conexão só leitura não consegue propor", async () => {
      const r = await executeSectorTool(session(A.ctx, ["read"]), { sector: "prazos_tarefas_agenda", tool: "propor_tarefa", args: { title: "Não deveria" } });
      expect(r).toMatchObject({ status: "ERROR", code: "forbidden" });
    });
  });

  describe("meta-ferramentas e MCP no modo setores", () => {
    it("listar_setores → listar_ferramentas_do_setor → executar", async () => {
      const s = session(A.ctx);
      const sectors = await callMetaTool(s, "listar_setores", {});
      expect(sectors.ok).toBe(true);
      expect((sectors.data as { setores: { setor: string }[] }).setores.map((x) => x.setor)).toContain("processos_casos");
      const tools = await callMetaTool(s, "listar_ferramentas_do_setor", { setor: "processos_casos" });
      expect((tools.data as { ferramentas: { nome: string; policy: string }[] }).ferramentas).toEqual(expect.arrayContaining([expect.objectContaining({ nome: "propor_processo", policy: "stage_for_approval" })]));
      const bad = await callMetaTool(s, "executar_ferramenta_do_setor", { setor: "processos_casos", tool: "buscar_processos", escritorioId: B.org.id });
      expect(bad).toMatchObject({ ok: false, code: "validation_error" });
    });

    it("tools/list devolve só as meta-ferramentas e tools/call passa pelo executor", async () => {
      const pr = { id: "k1", kind: "KEY" as const, connection: "Chave: t", scopes: new Set(["read", "propose"] as const) as never, ctx: A.ctx };
      const list = (await handleRpc(pr, { jsonrpc: "2.0", id: 1, method: "tools/list" }, "setores"))?.result as { tools: { name: string }[] };
      expect(list.tools.map((t) => t.name)).toEqual(["listar_setores", "listar_ferramentas_do_setor", "executar_ferramenta_do_setor", "executar_plano", "ver_execucao"]);
      const call = (await handleRpc(pr, { jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "executar_ferramenta_do_setor", arguments: { setor: "clientes_partes", tool: "buscar_clientes", args: {} } } }, "setores"))?.result as { isError: boolean; content: { text: string }[] };
      expect(call.isError).toBe(false);
      expect(call.content[0]?.text).toContain("trace_id");
      // Modo padrão continua igual.
      const legacy = (await handleRpc(pr, { jsonrpc: "2.0", id: 3, method: "tools/list" }))?.result as { tools: { name: string }[] };
      expect(legacy.tools.length).toBeGreaterThan(50);
    });
  });
});
