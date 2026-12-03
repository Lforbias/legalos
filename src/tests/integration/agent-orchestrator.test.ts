import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { db } from "@/lib/db/client";
import { __setToolChatForTests, type ToolChatProvider } from "@/lib/ai/tool-chat";
import { callMetaTool } from "@/server/agents/gateway/meta-tools";
import { cancelRun, getRunView, startPlannedRun } from "@/server/agents/orchestrator/engine";
import { validatePlan } from "@/server/agents/orchestrator/plan";
import { planAndRun } from "@/server/agents/orchestrator/planner";
import type { GatewaySession } from "@/server/agents/registry/types";
import type { TenantContext } from "@/server/context";
import { approveProposal, rejectProposal } from "@/server/services/rute-proposal.service";
import { setRuteFeature } from "@/server/services/rute-settings.service";
import { addMember, makeOrgWithOwner } from "./helpers";

const session = (tenant: TenantContext, channel: GatewaySession["channel"] = "MCP"): GatewaySession => ({
  tenant, channel, connection: "Teste orquestrador", provider: "TESTE", principalId: "test-orchestrator", scopes: new Set(["read", "propose"]),
});
const step = (r: Awaited<ReturnType<typeof getRunView>>, id: string) => r.steps.find((s) => s.id === id)!;
const ref = (path: string) => ({ $ref: path });

describe("Orquestrador sequencial (Fase 2)", () => {
  let A: Awaited<ReturnType<typeof makeOrgWithOwner>>;
  let B: Awaited<ReturnType<typeof makeOrgWithOwner>>;
  let lawyer: Awaited<ReturnType<typeof addMember>>;
  let clientId: string;
  beforeAll(async () => {
    A = await makeOrgWithOwner("orq-a");
    B = await makeOrgWithOwner("orq-b");
    for (const o of [A, B]) {
      await setRuteFeature(o.ctx, "mcp", true, { consent: true });
      await setRuteFeature(o.ctx, "proposals", true);
      await setRuteFeature(o.ctx, "assistant", true);
    }
    lawyer = await addMember(A.org.id, "LAWYER", "orq-adv");
    clientId = (await db.client.create({ data: { organizationId: A.org.id, name: "Maria Orquestra", type: "PERSON" } })).id;
  });
  afterEach(() => __setToolChatForTests(undefined));

  describe("validação do plano", () => {
    const s = (input: unknown) => () => validatePlan(session(A.ctx), input);
    it("recusa referência para frente, ids fora de ordem e ferramenta fora do setor", () => {
      expect(s({ goal: "x x x", steps: [{ id: "s1", setor: "prazos_tarefas_agenda", tool: "propor_tarefa", args: { title: "abc", clientId: ref("s2.data.0.id") } }, { id: "s2", setor: "clientes_partes", tool: "buscar_clientes" }] })).toThrow(/não vem antes/);
      expect(s({ goal: "x x x", steps: [{ id: "s2", setor: "clientes_partes", tool: "buscar_clientes" }] })).toThrow(/s1/);
      expect(s({ goal: "x x x", steps: [{ id: "s1", setor: "financeiro_honorarios", tool: "buscar_clientes" }] })).toThrow(/não pertence/);
    });
    it("exige o tipo certo de referência: data de leitura, resultId de escrita", () => {
      expect(s({ goal: "x x x", steps: [{ id: "s1", setor: "prazos_tarefas_agenda", tool: "propor_tarefa", args: { title: "abc" } }, { id: "s2", setor: "prazos_tarefas_agenda", tool: "propor_comentario_tarefa", args: { taskId: ref("s1.data.id"), body: "x" } }] })).toThrow(/resultId/);
      expect(s({ goal: "x x x", steps: [{ id: "s1", setor: "clientes_partes", tool: "buscar_clientes" }, { id: "s2", setor: "prazos_tarefas_agenda", tool: "propor_tarefa", args: { title: "abc", clientId: ref("s1.resultId") } }] })).toThrow(/leitura/);
      const ok = validatePlan(session(A.ctx), { goal: "x x x", steps: [{ id: "s1", setor: "clientes_partes", tool: "buscar_clientes" }, { id: "s2", setor: "prazos_tarefas_agenda", tool: "propor_tarefa", args: { title: "abc", clientId: ref("s1.data.0.id") } }] });
      expect(ok.steps[1]).toMatchObject({ policy: "stage_for_approval", dependsOn: ["s1"] });
    });
  });

  it("cadeia completa: lê → propõe com $ref → espera aprovação → continua com o id criado → termina", async () => {
    const plan = {
      goal: "Tarefa e comentário para a Maria Orquestra",
      steps: [
        { id: "s1", setor: "clientes_partes", tool: "buscar_clientes", args: { q: "Orquestra" }, label: "Achar a cliente" },
        { id: "s2", setor: "prazos_tarefas_agenda", tool: "propor_tarefa", args: { title: "Revisar procuração", clientId: ref("s1.data.0.id") } },
        { id: "s3", setor: "prazos_tarefas_agenda", tool: "propor_comentario_tarefa", args: { taskId: ref("s2.resultId"), body: "Falta a assinatura." } },
      ],
    };
    let r = await startPlannedRun(session(A.ctx), plan);
    expect(r.state).toBe("WAITING_APPROVAL");
    expect(r.steps.map((s) => s.status)).toEqual(["DONE", "WAITING_APPROVAL", "PENDING"]);
    const p2 = await db.aiProposal.findUniqueOrThrow({ where: { id: step(r, "s2").proposalId! } });
    expect(p2).toMatchObject({ traceId: r.id, status: "PENDING" });
    expect((p2.payload as { clientId: string }).clientId).toBe(clientId);

    // Outra pessoa do escritório aprova: a retomada roda com as permissões de quem iniciou o run.
    await approveProposal(lawyer.ctx, p2.id, { confirmHighRisk: true });
    r = await getRunView(A.ctx, r.id);
    const taskId = step(r, "s2").resultId!;
    expect(await db.task.findUniqueOrThrow({ where: { id: taskId } })).toMatchObject({ title: "Revisar procuração", clientId });
    expect(r.steps.map((s) => s.status)).toEqual(["DONE", "DONE", "WAITING_APPROVAL"]);
    const p3 = await db.aiProposal.findUniqueOrThrow({ where: { id: step(r, "s3").proposalId! } });
    expect((p3.payload as { taskId: string }).taskId).toBe(taskId);

    await approveProposal(A.ctx, p3.id, { confirmHighRisk: true });
    r = await getRunView(A.ctx, r.id);
    expect(r.state).toBe("DONE");
    const steps = await db.agentStep.findMany({ where: { runId: r.id }, orderBy: { seq: "asc" }, select: { planStep: true, status: true } });
    expect(steps).toEqual([{ planStep: "s1", status: "DONE" }, { planStep: "s2", status: "PENDING_APPROVAL" }, { planStep: "s3", status: "PENDING_APPROVAL" }]);
  });

  it("proposta recusada: etapa falha, dependentes são puladas e o run termina como não concluído", async () => {
    const r0 = await startPlannedRun(session(A.ctx), { goal: "Recusa em cadeia", steps: [
      { id: "s1", setor: "prazos_tarefas_agenda", tool: "propor_tarefa", args: { title: "Será recusada" } },
      { id: "s2", setor: "prazos_tarefas_agenda", tool: "propor_comentario_tarefa", args: { taskId: ref("s1.resultId"), body: "nunca" } },
    ] });
    await rejectProposal(A.ctx, step(r0, "s1").proposalId!, "não");
    const r = await getRunView(A.ctx, r0.id);
    expect(r.state).toBe("FAILED");
    expect(r.steps.map((s) => [s.status, s.error?.code])).toEqual([["FAILED", "proposal_rejected"], ["SKIPPED", "dependency_failed"]]);
  });

  it("referência sem valor não executa com argumento vazio", async () => {
    const r = await startPlannedRun(session(A.ctx), { goal: "Cliente inexistente", steps: [
      { id: "s1", setor: "clientes_partes", tool: "buscar_clientes", args: { q: "ninguem-com-este-nome-xyz" } },
      { id: "s2", setor: "prazos_tarefas_agenda", tool: "propor_tarefa", args: { title: "Não deve nascer", clientId: ref("s1.data.0.id") } },
    ] });
    expect(r.state).toBe("FAILED");
    expect(step(r, "s2")).toMatchObject({ status: "FAILED", error: { code: "ref_unresolved" } });
    expect(await db.aiProposal.count({ where: { organizationId: A.org.id, title: "Não deve nascer" } })).toBe(0);
  });

  it("cancelar recusa as propostas pendentes do run; outro escritório não enxerga o run", async () => {
    const r0 = await startPlannedRun(session(A.ctx), { goal: "Vai ser cancelada", steps: [{ id: "s1", setor: "prazos_tarefas_agenda", tool: "propor_tarefa", args: { title: "Cancelar esta" } }] });
    await expect(getRunView(B.ctx, r0.id)).rejects.toThrow();
    await expect(getRunView(lawyer.ctx, r0.id)).rejects.toThrow();
    const r = await cancelRun(A.ctx, r0.id);
    expect(r.state).toBe("CANCELED");
    expect((await db.aiProposal.findUniqueOrThrow({ where: { id: step(r0, "s1").proposalId! } })).status).toBe("REJECTED");
  });

  it("meta-ferramentas executar_plano e ver_execucao", async () => {
    const s = session(A.ctx);
    const started = await callMetaTool(s, "executar_plano", { plano: { goal: "Pelo MCP", steps: [{ id: "s1", setor: "prazos_tarefas_agenda", tool: "propor_tarefa", args: { title: "Tarefa via executar_plano" } }] } });
    expect(started.ok).toBe(true);
    const data = started.data as { trace_id: string; situacao: string };
    expect(data.situacao).toBe("WAITING_APPROVAL");
    const seen = await callMetaTool(s, "ver_execucao", { trace_id: data.trace_id });
    expect(seen.data).toMatchObject({ trace_id: data.trace_id, etapas: [{ id: "s1", situacao: "WAITING_APPROVAL" }] });
    expect((await callMetaTool(session(B.ctx), "ver_execucao", { trace_id: data.trace_id })).code).toBe("not_found");
    expect((await callMetaTool(s, "executar_plano", { plano: { goal: "ruim", steps: [{ id: "s1", setor: "x", tool: "y" }] } })).code).toBe("validation_error");
  });

  it("planejador: o modelo lê, registra o plano (corrigindo erro) e o run executa", async () => {
    const calls: string[] = [];
    const fake: ToolChatProvider = {
      name: "fake", model: "fake-1",
      async run(i) {
        calls.push(await i.runTool("listar_ferramentas_do_setor", { setor: "clientes_partes" }));
        const read = await i.runTool("executar_leitura", { setor: "clientes_partes", tool: "buscar_clientes", args: { q: "Orquestra" } });
        calls.push(await i.runTool("executar_leitura", { setor: "prazos_tarefas_agenda", tool: "propor_tarefa", args: { title: "não pode" } }));
        const id = /"id": "([0-9a-f-]{36})"/.exec(read)?.[1];
        calls.push(await i.runTool("registrar_plano", { goal: "Planejado", steps: [{ id: "s2", setor: "prazos_tarefas_agenda", tool: "propor_tarefa", args: { title: "x" } }] }));
        calls.push(await i.runTool("registrar_plano", { goal: "Tarefa para a Maria", steps: [{ id: "s1", setor: "prazos_tarefas_agenda", tool: "propor_tarefa", args: { title: "Ligar para a Maria", clientId: id } }] }));
        return { text: "Plano: propor tarefa para a Maria.", inputTokens: 10, outputTokens: 5, model: "fake-1", toolCalls: 5 };
      },
    };
    __setToolChatForTests(fake);
    const r = await planAndRun(session(A.ctx, "AGENT"), "Crie uma tarefa para ligar para a Maria Orquestra");
    expect(calls[1]).toMatch(/escrita/);
    expect(calls[2]).toMatch(/s1/);
    expect(calls[3]).toMatch(/Plano aceito/);
    expect(r).toMatchObject({ state: "WAITING_APPROVAL", summary: expect.stringContaining("aguardando") });
    const p = await db.aiProposal.findUniqueOrThrow({ where: { id: step(r, "s1").proposalId! } });
    expect(p.payload).toMatchObject({ title: "Ligar para a Maria", clientId });
    const steps = await db.agentStep.findMany({ where: { runId: r.id }, orderBy: { seq: "asc" }, select: { planStep: true, tool: true } });
    expect(steps).toEqual([{ planStep: "planejamento", tool: "buscar_clientes" }, { planStep: "s1", tool: "propor_tarefa" }]);
  });
});
