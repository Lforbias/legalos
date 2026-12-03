import { z } from "zod";
import { ValidationError } from "@/lib/permissions/check";
import { isSectorKey, resolveSectorTool } from "../registry/sector-registry";
import type { GatewaySession, Policy, SectorKey } from "../registry/types";

/**
 * Plano do orquestrador: etapas em ordem, cada uma chamando UMA ferramenta de UM setor.
 * Um argumento pode apontar para a saída de uma etapa anterior com { "$ref": "<etapa>.<caminho>" }:
 *   - "s1.data.0.id"     → valor no resultado de uma leitura (policy auto)
 *   - "s2.proposalId"    → id da proposta criada por uma escrita
 *   - "s2.resultId"      → id do registro criado DEPOIS que uma pessoa aprovar a proposta (a etapa seguinte espera)
 * O servidor resolve as referências; o modelo não copia ids entre etapas.
 */

export const MAX_STEPS = 15;
const STEP_ID = /^s([1-9]\d?)$/;
const REF = /^(s[1-9]\d?)\.(data(?:\.[A-Za-z0-9_]+)+|proposalId|resultId|ids\.[A-Za-z0-9_]+)$/;

export const planStepSchema = z.object({
  id: z.string().regex(STEP_ID, "Use ids s1, s2, s3…"),
  setor: z.string(),
  tool: z.string().min(1).max(120),
  args: z.record(z.string(), z.unknown()).default({}),
  dependsOn: z.array(z.string().regex(STEP_ID)).max(MAX_STEPS).optional(),
  /** Frase curta para a pessoa entender a etapa na tela de acompanhamento. */
  label: z.string().trim().max(160).optional(),
}).strict();

export const planSchema = z.object({
  goal: z.string().trim().min(3).max(500),
  steps: z.array(planStepSchema).min(1).max(MAX_STEPS),
}).strict();

export type PlanInput = z.input<typeof planSchema>;
export type PlanStep = z.output<typeof planStepSchema>;

export type StepStatus = "PENDING" | "DONE" | "WAITING_APPROVAL" | "FAILED" | "SKIPPED" | "CANCELED";

/** Estado persistido de cada etapa em agent_runs.plan. Só os valores que etapas seguintes usam são guardados. */
export type StepState = {
  id: string;
  setor: SectorKey;
  tool: string;
  args: Record<string, unknown>;
  dependsOn: string[];
  label: string | null;
  policy: Policy;
  status: StepStatus;
  proposalId?: string | null;
  resultId?: string | null;
  /** Valores resolvidos para as referências de outras etapas: { "data.0.id": "…" }. */
  outputs?: Record<string, unknown>;
  error?: { code: string; message: string } | null;
};

export type PlanState = { goal: string; steps: StepState[] };

export type Ref = { step: string; path: string };

export function parseRef(v: unknown): Ref | null {
  if (!v || typeof v !== "object" || Array.isArray(v)) return null;
  const keys = Object.keys(v);
  if (keys.length !== 1 || keys[0] !== "$ref") return null;
  const raw = (v as { $ref: unknown }).$ref;
  if (typeof raw !== "string") throw new ValidationError(`Referência inválida: ${String(raw)}.`);
  const m = REF.exec(raw);
  if (!m) throw new ValidationError(`Referência inválida: "${raw}". Use sN.data.<caminho>, sN.proposalId, sN.resultId ou sN.ids.<campo>.`);
  return { step: m[1]!, path: m[2]! };
}

/** Todas as referências usadas nos argumentos (em qualquer profundidade). */
export function collectRefs(args: unknown, out: Ref[] = []): Ref[] {
  const ref = parseRef(args);
  if (ref) { out.push(ref); return out; }
  if (Array.isArray(args)) for (const v of args) collectRefs(v, out);
  else if (args && typeof args === "object") for (const v of Object.values(args)) collectRefs(v, out);
  return out;
}

/**
 * Valida o plano contra o registro, com as permissões de QUEM vai executar.
 * Regras: ids únicos e em ordem; dependências só para trás; referência implica dependência;
 * "data.*" só de leitura; "proposalId"/"resultId" só de escrita.
 */
export function validatePlan(session: GatewaySession, input: unknown): PlanState {
  const parsed = planSchema.safeParse(input);
  if (!parsed.success) {
    const i = parsed.error.issues[0];
    throw new ValidationError(`Plano inválido: ${i?.path.join(".") || "plano"} — ${i?.message}`);
  }
  const seen = new Map<string, StepState>();
  const steps: StepState[] = [];
  for (const [index, s] of parsed.data.steps.entries()) {
    if (s.id !== `s${index + 1}`) throw new ValidationError(`Plano inválido: a etapa ${index + 1} deve ter id "s${index + 1}".`);
    if (!isSectorKey(s.setor)) throw new ValidationError(`Plano inválido: setor desconhecido em ${s.id} (${s.setor}).`);
    let policy: Policy;
    try {
      policy = resolveSectorTool(session, s.setor, s.tool).policy;
    } catch (e) {
      throw new ValidationError(`Plano inválido em ${s.id}: ${e instanceof Error ? e.message : "ferramenta indisponível"}`);
    }
    const deps = new Set(s.dependsOn ?? []);
    for (const ref of collectRefs(s.args)) {
      const target = seen.get(ref.step);
      if (!target) throw new ValidationError(`Plano inválido em ${s.id}: a referência ${ref.step}.${ref.path} aponta para uma etapa que não vem antes.`);
      if (ref.path.startsWith("data.") && target.policy !== "auto") throw new ValidationError(`Plano inválido em ${s.id}: ${ref.step} é uma escrita; use ${ref.step}.resultId (registro criado após aprovação) ou ${ref.step}.proposalId.`);
      if ((ref.path === "proposalId" || ref.path === "resultId") && target.policy !== "stage_for_approval") throw new ValidationError(`Plano inválido em ${s.id}: ${ref.step} é uma leitura; use ${ref.step}.data.<caminho>.`);
      deps.add(ref.step);
    }
    for (const d of deps) if (!seen.has(d)) throw new ValidationError(`Plano inválido em ${s.id}: depende de ${d}, que não vem antes.`);
    const state: StepState = { id: s.id, setor: s.setor, tool: s.tool, args: s.args, dependsOn: [...deps], label: s.label ?? null, policy, status: "PENDING" };
    seen.set(s.id, state);
    steps.push(state);
  }
  return { goal: parsed.data.goal, steps };
}

/** Caminhos de cada etapa que alguma etapa seguinte referencia (para guardar só o necessário). */
export function referencedPaths(plan: PlanState, stepId: string): string[] {
  const out = new Set<string>();
  for (const s of plan.steps) for (const r of collectRefs(s.args)) if (r.step === stepId && (r.path.startsWith("data.") || r.path.startsWith("ids."))) out.add(r.path);
  return [...out];
}

export function readPath(data: unknown, path: string): unknown {
  let cur: unknown = data;
  for (const part of path.split(".").slice(1)) {
    if (cur === null || cur === undefined) return undefined;
    if (Array.isArray(cur)) cur = /^\d+$/.test(part) ? cur[Number(part)] : undefined;
    else if (typeof cur === "object") cur = (cur as Record<string, unknown>)[part];
    else return undefined;
  }
  return cur;
}

export class UnresolvedRefError extends Error {
  constructor(readonly ref: string) {
    super(`A referência ${ref} não tem valor (resultado vazio ou registro não criado).`);
  }
}

/** Substitui as referências pelos valores já obtidos. Valor ausente é erro: nunca executa com argumento vazio. */
export function resolveArgs(plan: PlanState, args: unknown): unknown {
  const ref = parseRef(args);
  if (ref) {
    const src = plan.steps.find((s) => s.id === ref.step);
    const value = ref.path === "proposalId" ? src?.proposalId
      : ref.path === "resultId" ? src?.resultId
      : src?.outputs?.[ref.path];
    if (value === undefined || value === null || value === "") throw new UnresolvedRefError(`${ref.step}.${ref.path}`);
    return value;
  }
  if (Array.isArray(args)) return args.map((v) => resolveArgs(plan, v));
  if (args && typeof args === "object") return Object.fromEntries(Object.entries(args).map(([k, v]) => [k, resolveArgs(plan, v)]));
  return args;
}
