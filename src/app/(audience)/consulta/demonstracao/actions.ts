"use server";
import { headers } from "next/headers";
import { RateLimiter } from "@/lib/security/rate-limit";
import { chaveIp } from "@/lib/busca/ip";
import { logger } from "@/lib/logging/logger";
import { viewer } from "@/server/audience/auth";
import { pedidoDemoSchema, pedirDemoConsulta } from "@/server/audience/consulta-demo";
import { buscaAtiva } from "@/server/busca/service";

const limite = new RateLimiter(5, 3600000);
const CAMPOS = ["nome", "email", "whatsapp", "escritorio"] as const;

export type EstadoDemo = { ok?: boolean; erro?: string; valores?: Partial<Record<(typeof CAMPOS)[number], string>> };

export async function enviarDemo(_antes: EstadoDemo, form: FormData): Promise<EstadoDemo> {
  const valores = Object.fromEntries(CAMPOS.map((c) => [c, String(form.get(c) ?? "").slice(0, 254)]));
  // Campo escondido: só robô preenche. Responde como sucesso, sem gravar.
  if (form.get("site")) return { ok: true };
  if (!(await buscaAtiva())) return { erro: "Este formulário não está disponível agora.", valores };
  const ip = chaveIp(await headers());
  if (!limite.check(ip)) return { erro: "Muitos envios. Aguarde um pouco e tente de novo.", valores };
  const lido = pedidoDemoSchema.safeParse(Object.fromEntries(form));
  if (!lido.success) return { erro: lido.error.issues[0]?.message ?? "Confira os campos.", valores };
  try {
    await pedirDemoConsulta(lido.data, (await viewer())?.id ?? null);
  } catch (e) {
    logger.error("consulta.demo_failed", { error: e instanceof Error ? e.name : "erro" });
    return { erro: "Não foi possível enviar agora. Tente de novo.", valores };
  }
  return { ok: true };
}
