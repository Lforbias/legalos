import "server-only";
import { headers } from "next/headers";
import { chaveIp } from "@/lib/busca/ip";
import { viewer } from "@/server/audience/auth";
import type { Visitante } from "@/lib/busca/types";

/** Visitante da requisição atual, para passar ao serviço. O IP serve só ao limite de consultas (não é gravado). */
export async function visitante(): Promise<Visitante> {
  const ip = chaveIp(await headers());
  return { ip, comConta: Boolean(await viewer()) };
}
