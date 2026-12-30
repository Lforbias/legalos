/** Confere o SQL do LegalOS Busca no Postgres de verdade (cache, pausa e remoções). A fonte é falsa. */
import { beforeAll, describe, expect, it, vi } from "vitest";
vi.mock("server-only", () => ({}));
import { sql, uid } from "@/server/audience/store";
import { zerarLimites } from "@/server/busca/fonte";
import { consultarProcesso, decidirRemocao, definirInterruptor, estadoBusca, listarRemocoes, pedirRemocao } from "@/server/busca/service";
import { computeCnjCheck } from "@/lib/validation/br-documents";
import { djenItem, djenPage } from "../fixtures/djen-samples";

const cnj = (seq: string) => `${seq}${computeCnjCheck({ sequence: seq, year: "2025", segment: "8", court: "26", origin: "0100" })}20258260100`;
const A = cnj("0000001");
const quem = { ip: "2.2.2.2", comConta: false };
let chamadas = 0;
const fonte = (status: number) => async () => (chamadas++, { status, body: status === 200 ? djenPage([djenItem({ numero_processo: A })]) : "" });

describe("LegalOS Busca no banco", () => {
  beforeAll(async () => {
    zerarLimites(quem.ip);
    await sql("UPDATE audience_settings SET legal_approved=true WHERE id=1");
    await definirInterruptor(true);
  });

  it("usa o cache, oculta a pedido e volta quando recusado", async () => {
    const ver = () => consultarProcesso(A, quem, { http: fonte(200) });
    expect((await ver()).ok).toBe(true);
    expect((await ver()).ok).toBe(true);
    expect(chamadas).toBe(1);
    const p = await pedirRemocao({ tipo: "processo", alvo: A, nome: "Pessoa Teste", email: "teste@example.com", motivo: "Peço a remoção." }, quem);
    if (!p.ok) throw new Error(p.mensagem);
    expect(await ver()).toMatchObject({ codigo: "REMOVIDO" });
    expect(await listarRemocoes("pendente")).toMatchObject([{ id: p.dados.protocolo, alvo: A, status: "pendente" }]);
    await decidirRemocao(p.dados.protocolo, "recusada", uid());
    expect((await ver()).ok).toBe(true);
    expect(await listarRemocoes()).toMatchObject([{ status: "recusada" }]);
    // Depois de uma recusa, o mesmo item não volta a sumir sozinho: só se a análise mantiver.
    const de_novo = await pedirRemocao({ tipo: "processo", alvo: A, nome: "Pessoa Teste", email: "teste@example.com", motivo: "Peço de novo." }, quem);
    if (!de_novo.ok) throw new Error(de_novo.mensagem);
    expect(de_novo.dados.oculto).toBe(false);
    expect((await ver()).ok).toBe(true);
    await decidirRemocao(de_novo.dados.protocolo, "mantida", uid());
    expect(await ver()).toMatchObject({ codigo: "REMOVIDO" });
  });

  it("grava a pausa depois de um 429", async () => {
    expect(await consultarProcesso(cnj("0000002"), quem, { http: fonte(429) })).toMatchObject({ codigo: "FONTE_BLOQUEOU" });
    expect((await estadoBusca()).pausadaAte).not.toBeNull();
    expect(await consultarProcesso(cnj("0000003"), quem, { http: fonte(200) })).toMatchObject({ codigo: "FONTE_PAUSADA" });
    expect(chamadas).toBe(2);
  });
});
