"use server";
import { z } from "zod";
import { logger } from "@/lib/logging/logger";
import { digitosCnj, lerOab } from "@/lib/busca/links";
import type { TipoRemocao } from "@/lib/busca/types";
import { pedirRemocao } from "@/server/busca/service";
import { visitante } from "@/server/busca/visitor";

export type EstadoRemocao = {
  protocolo?: string;
  oculto?: boolean;
  erro?: string;
  valores?: { tipo: string; alvo: string; nome: string; email: string; motivo: string };
};

const schema = z.object({
  tipo: z.enum(["processo", "oab", "publicacao"], "Escolha o que deve ser removido."),
  alvo: z.string().trim().min(1, "Informe o que deve ser removido.").max(60),
  nome: z.string().trim().min(2, "Informe seu nome.").max(100),
  email: z.email("Informe um e-mail válido.").max(254).transform((s) => s.toLowerCase()),
  motivo: z.string().trim().min(10, "Explique o motivo em pelo menos 10 letras.").max(1000),
});

/** Deixa o alvo no formato que o serviço espera: 20 dígitos, "UF123456" ou o id do DJEN. */
function normalizar(tipo: TipoRemocao, alvo: string): string | null {
  if (tipo === "processo") return digitosCnj(alvo);
  if (tipo === "oab") {
    const m = /^(?:OAB[\s/.-]*)?([A-Za-z]{2})[\s/.-]*([\d.\s]+)$/i.exec(alvo);
    const o = m ? lerOab(m[1]!, m[2]!) : null;
    return o ? o.uf + o.oab : null;
  }
  return /^[\w-]{1,40}$/.test(alvo) ? alvo : null;
}

const INVALIDO: Record<TipoRemocao, string> = {
  processo: "Número de processo inválido. Confira os 20 dígitos.",
  oab: "OAB inválida. Escreva a UF e o número, como SP123456.",
  publicacao: "Código da publicação inválido. Use o link de remoção ao lado dela.",
};

export async function enviarRemocao(_antes: EstadoRemocao, form: FormData): Promise<EstadoRemocao> {
  const campo = (n: string) => String(form.get(n) ?? "").slice(0, 1000);
  const valores = { tipo: campo("tipo"), alvo: campo("alvo"), nome: campo("nome"), email: campo("email"), motivo: campo("motivo") };
  // Campo escondido: só robô preenche. Nada é gravado nem ocultado.
  if (form.get("site")) return { erro: "Não foi possível enviar.", valores };
  const lido = schema.safeParse(valores);
  if (!lido.success) return { erro: lido.error.issues[0]?.message ?? "Confira os campos.", valores };
  const alvo = normalizar(lido.data.tipo, lido.data.alvo);
  if (!alvo) return { erro: INVALIDO[lido.data.tipo], valores };
  try {
    const r = await pedirRemocao({ ...lido.data, alvo }, await visitante());
    return r.ok ? { protocolo: r.dados.protocolo, oculto: r.dados.oculto } : { erro: r.mensagem, valores };
  } catch (e) {
    logger.error("consulta.remocao_failed", { error: e instanceof Error ? e.name : "erro" });
    return { erro: "Não foi possível enviar agora. Tente de novo.", valores };
  }
}
