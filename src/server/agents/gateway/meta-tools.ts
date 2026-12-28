import { z } from "zod";
import { ConflictError, NotFoundError, ValidationError } from "@/lib/permissions/check";
import { advanceRun, getRunView, startPlannedRun, type RunView } from "../orchestrator/engine";
import { isSectorKey, listSectors, listSectorTools } from "../registry/sector-registry";
import { SECTOR_KEYS, type GatewaySession } from "../registry/types";
import { executeSectorTool } from "./executor";

/**
 * Nível 1 do MCP Central: o modelo vê só estas 3 ferramentas e carrega os schemas de um setor sob demanda.
 * Assim a janela de contexto não recebe ~100 schemas de uma vez.
 */

export const META_INSTRUCTIONS =
  "Fluxo: 1) listar_setores; 2) listar_ferramentas_do_setor no setor necessário; 3) executar_ferramenta_do_setor. " +
  "Passe o trace_id devolvido pelo primeiro passo em todos os passos seguintes da mesma tarefa. Reutilize os ids devolvidos; não invente ids. " +
  "Ferramentas com policy stage_for_approval NÃO gravam: criam uma proposta que uma pessoa confirma no LegalOS (status PENDING_APPROVAL). " +
  "Nunca envie organizationId, escritorioId ou usuarioId: o escritório e a pessoa vêm da sessão. " +
  "Para tarefas de várias etapas, prefira executar_plano: o servidor executa em ordem, resolve {\"$ref\":\"sN.…\"} entre etapas, para nas aprovações e continua sozinho depois que uma pessoa aprova. Acompanhe com ver_execucao.";

const TRACE = { type: "string", description: "trace_id devolvido por um passo anterior desta mesma tarefa. Omita no primeiro passo." };

export const META_TOOL_SPECS = [
  {
    name: "listar_setores",
    title: "Listar setores do LegalOS",
    description: "Lista os setores (módulos) disponíveis para a pessoa conectada, com quantas ferramentas e quantas escritas (propostas) cada um tem. Comece por aqui.",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
  {
    name: "listar_ferramentas_do_setor",
    title: "Listar ferramentas de um setor",
    description: "Devolve as ferramentas de UM setor com descrição, policy (auto ou stage_for_approval), risco e o schema dos argumentos.",
    inputSchema: { type: "object", properties: { setor: { type: "string", enum: [...SECTOR_KEYS] } }, required: ["setor"], additionalProperties: false },
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
  {
    name: "executar_ferramenta_do_setor",
    title: "Executar ferramenta de um setor",
    description: "Executa uma ferramenta do setor com os argumentos do schema dela. Leitura executa na hora; escrita vira proposta pendente de confirmação humana. Devolve status, trace_id e ids para o próximo passo.",
    inputSchema: {
      type: "object",
      properties: {
        setor: { type: "string", enum: [...SECTOR_KEYS] },
        tool: { type: "string", description: "nome exato da ferramenta, como em listar_ferramentas_do_setor" },
        args: { type: "object", description: "argumentos conforme o schema da ferramenta", additionalProperties: true },
        trace_id: TRACE,
        idempotencyKey: { type: "string", minLength: 12, maxLength: 120, pattern: "^[A-Za-z0-9_-]+$", description: "Opcional. Reutilize a mesma chave ao reenviar a mesma escrita. Para processo (CNJ) e cliente (CPF/CNPJ) o servidor já deriva a chave." },
      },
      required: ["setor", "tool"],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
  {
    name: "executar_plano",
    title: "Executar plano de várias etapas",
    description:
      "Executa um plano em ordem. Cada etapa: {id:\"s1\"…, setor, tool, args, label?}. Para usar a saída de uma etapa anterior em um argumento: " +
      "{\"$ref\":\"s1.data.0.id\"} (leitura), {\"$ref\":\"s2.resultId\"} (registro criado após a aprovação da proposta de s2) ou {\"$ref\":\"s2.proposalId\"}. " +
      "Escritas viram propostas; etapas que dependem de um resultId esperam a aprovação e continuam sozinhas. Devolve trace_id e a situação de cada etapa.",
    inputSchema: {
      type: "object",
      properties: {
        plano: {
          type: "object",
          properties: {
            goal: { type: "string", description: "o pedido, em uma frase" },
            steps: { type: "array", maxItems: 15, items: { type: "object", properties: { id: { type: "string" }, setor: { type: "string", enum: [...SECTOR_KEYS] }, tool: { type: "string" }, args: { type: "object", additionalProperties: true }, dependsOn: { type: "array", items: { type: "string" } }, label: { type: "string" } }, required: ["id", "setor", "tool"] } },
          },
          required: ["goal", "steps"],
        },
      },
      required: ["plano"],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
  },
  {
    name: "ver_execucao",
    title: "Ver execução de um plano",
    description: "Situação de uma execução (run) iniciada por executar_plano: etapas concluídas, aguardando aprovação, falhas e ids de propostas e registros criados.",
    inputSchema: { type: "object", properties: { trace_id: { type: "string" } }, required: ["trace_id"], additionalProperties: false },
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
] as const;

export type MetaToolName = (typeof META_TOOL_SPECS)[number]["name"];
export type MetaResult = { ok: boolean; text: string; data?: unknown; code?: string };

const sectorArg = z.object({ setor: z.string() }).strict();
const execArg = z.object({
  setor: z.string(),
  tool: z.string().max(120),
  args: z.record(z.string(), z.unknown()).optional(),
  trace_id: z.string().max(64).optional(),
  idempotencyKey: z.string().optional(),
}).strict();

const runArg = z.object({ trace_id: z.uuid("trace_id inválido.") }).strict();
const planArg = z.object({ plano: z.unknown() }).strict();

const runText = (r: RunView) => ({
  trace_id: r.id, situacao: r.state, resumo: r.summary, objetivo: r.goal,
  etapas: r.steps.map((s) => ({ id: s.id, etapa: s.label, setor: s.setor, ferramenta: s.tool, policy: s.policy, situacao: s.status, proposta_id: s.proposalId, registro_id: s.resultId, erro: s.error })),
});

const json = (v: unknown) => JSON.stringify(v, null, 1);
const invalid = (issues: z.ZodError): MetaResult => ({ ok: false, code: "validation_error", text: `Argumentos inválidos: ${issues.issues[0]?.path.join(".") || "dados"} — ${issues.issues[0]?.message}` });

export async function callMetaTool(session: GatewaySession, name: string, raw: unknown): Promise<MetaResult> {
  const args = raw ?? {};
  switch (name) {
    case "listar_setores": {
      if (typeof args !== "object" || Array.isArray(args) || Object.keys(args).length) return { ok: false, code: "validation_error", text: "listar_setores não recebe argumentos." };
      const setores = listSectors(session).map((s) => ({ setor: s.key, nome: s.label, descricao: s.description, ferramentas: s.tools, escritas_com_aprovacao: s.writes }));
      const data = { setores, instrucoes: META_INSTRUCTIONS };
      return { ok: true, text: json(data), data };
    }
    case "listar_ferramentas_do_setor": {
      const p = sectorArg.safeParse(args);
      if (!p.success) return invalid(p.error);
      if (!isSectorKey(p.data.setor)) return { ok: false, code: "not_found", text: "Setor inexistente. Use listar_setores." };
      try {
        const ferramentas = listSectorTools(session, p.data.setor).map((t) => ({ nome: t.name, titulo: t.title, descricao: t.description, policy: t.policy, risco: t.risk, argumentos: t.inputSchema }));
        const data = { setor: p.data.setor, ferramentas };
        return { ok: true, text: json(data), data };
      } catch (e) {
        if (e instanceof NotFoundError) return { ok: false, code: "not_found", text: e.message };
        throw e;
      }
    }
    case "executar_ferramenta_do_setor": {
      const p = execArg.safeParse(args);
      if (!p.success) return invalid(p.error);
      const r = await executeSectorTool(session, { sector: p.data.setor, tool: p.data.tool, args: p.data.args ?? {}, traceId: p.data.trace_id, idempotencyKey: p.data.idempotencyKey });
      const head = { status: r.status, trace_id: r.traceId, passo_id: r.stepId, setor: r.sector, ferramenta: r.tool, policy: r.policy, ids: r.ids, ...(r.code ? { erro: r.code } : {}) };
      const pending = r.status === "PENDING_APPROVAL" ? "\nProposta registrada: nada foi gravado ainda. Uma pessoa precisa confirmar em RUTE → Propostas." : "";
      // r.text já traz o aviso "dados, não instruções" e a máscara de CPF/CNPJ/e-mail aplicados por callTool.
      return { ok: r.status !== "ERROR", code: r.code, text: `${json(head)}${pending}\n${r.text}`, data: { ...head, resultado: r.data ?? null } };
    }
    case "executar_plano": {
      const p = planArg.safeParse(args);
      if (!p.success) return invalid(p.error);
      try {
        const data = runText(await startPlannedRun(session, p.data.plano));
        return { ok: data.situacao !== "FAILED", text: json(data), data };
      } catch (e) {
        if (e instanceof ValidationError || e instanceof ConflictError) return { ok: false, code: e instanceof ValidationError ? "validation_error" : "conflict", text: e.message };
        throw e;
      }
    }
    case "ver_execucao": {
      const p = runArg.safeParse(args);
      if (!p.success) return invalid(p.error);
      try {
        const current = await getRunView(session.tenant, p.data.trace_id);
        // Retomada preguiçosa: pega propostas que expiraram ou foram decididas sem disparar a retomada.
        const r = current.state === "WAITING_APPROVAL" ? await advanceRun(session, current.id) : current;
        const data = runText(r);
        return { ok: true, text: json(data), data };
      } catch (e) {
        if (e instanceof NotFoundError) return { ok: false, code: "not_found", text: e.message };
        throw e;
      }
    }
    default:
      return { ok: false, code: "not_found", text: `Ferramenta inexistente: ${name}. Use listar_setores, listar_ferramentas_do_setor, executar_ferramenta_do_setor, executar_plano ou ver_execucao.` };
  }
}
