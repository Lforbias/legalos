import { z } from "zod";

/** Endereço pelo CEP (BrasilAPI, base pública). Só o CEP sai do LegalOS; a pessoa confere e edita o que vier. */
export type CepAddress = { street: string; district: string; city: string; state: string };

const reply = z.object({ state: z.string().length(2), city: z.string().max(120), neighborhood: z.string().max(120).nullish(), street: z.string().max(200).nullish() });

export async function lookupCep(input: string, fetchImpl: typeof fetch = fetch): Promise<CepAddress | null> {
  const cep = input.replace(/\D/g, "");
  if (cep.length !== 8) return null;
  const base = (process.env.CEP_API_URL ?? "https://brasilapi.com.br/api/cep/v1").replace(/\/$/, "");
  try {
    const res = await fetchImpl(`${base}/${cep}`, { headers: { accept: "application/json", "user-agent": "LegalOS/1.0" }, signal: AbortSignal.timeout(8_000) });
    if (!res.ok) return null;
    const j = reply.parse(await res.json());
    return { street: j.street ?? "", district: j.neighborhood ?? "", city: j.city, state: j.state };
  } catch {
    return null; // sem a consulta, o endereço continua sendo digitado à mão
  }
}
