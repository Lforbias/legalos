import { can, type TenantContext } from "@/server/context";

export type ActivityFormType = "tarefa" | "prazo" | "audiencia" | "evento";

/** Tipos que a pessoa pode criar em "Nova atividade". */
export function activityTypes(ctx: TenantContext): ActivityFormType[] {
  const canEvent = can(ctx, "tasks:write") || can(ctx, "deadlines:write");
  return [
    ...(can(ctx, "tasks:write") ? (["tarefa"] as const) : []),
    ...(can(ctx, "deadlines:write") && can(ctx, "cases:read") ? (["prazo"] as const) : []),
    ...(can(ctx, "deadlines:write") ? (["audiencia"] as const) : []),
    ...(canEvent ? (["evento"] as const) : []),
  ];
}
