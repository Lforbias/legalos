import { describe, expect, it } from "vitest";
import { checkItems, emvPixKey, itemsToCheck } from "@/lib/antifraud/detect";

const f = (id: string, v: string) => `${id}${String(v.length).padStart(2, "0")}${v}`;
export const emv = (key: string) => f("00", "01") + f("26", f("00", "br.gov.bcb.pix") + f("01", key)) + f("52", "0000") + f("53", "986") + f("58", "BR") + f("59", "FULANO DE TAL") + f("60", "SAO PAULO") + "6304ABCD";

const own = { linked: true, document: "52998224725", phones: ["5511988887777"], email: "cliente@example.test" };
const official = { keys: ["financeiro@escritorio.test"], phones: ["11 3333-4444"], openCharges: [] as string[] };
const run = (text: string, o = own) => checkItems(itemsToCheck(text, o), official);

describe("selo antigolpe: o que se confere", () => {
  it("lê a chave do Copia e Cola e recusa o que não fecha ou repete campo", () => {
    expect(emvPixKey(emv("golpe@x.test"))).toBe("golpe@x.test");
    expect(emvPixKey(emv("a@b.test") + f("26", f("00", "br.gov.bcb.pix") + f("01", "c@d.test")))).toBeNull();
    expect(emvPixKey("000201lixo")).toBeNull();
  });
  it("Copia e Cola: reconhece só a chave oficial, mesmo quebrado em linhas", () => {
    expect(run(emv("financeiro@escritorio.test"))).toMatchObject([{ kind: "EMV", known: true }]);
    const other = emv("golpista@x.test");
    expect(run(`paga isso\n${other.slice(0, 30)}\n${other.slice(30)}`)).toMatchObject([{ kind: "EMV", known: false }]);
    expect(run(emv("financeiro@escritorio.test").slice(0, 40))).toMatchObject([{ known: false }]);
  });
  it("telefone e chave: só com assunto de pagamento ou mandados sozinhos por cliente conhecido", () => {
    expect(run("Seu alvará saiu, ligue para (21) 97777-6666 e pague a taxa")).toMatchObject([{ value: "21977776666", known: false }]);
    expect(run("esse número é de vocês? +55 11 3333-4444")).toMatchObject([{ known: true }]);
    expect(run("(21) 97777-6666")).toHaveLength(1);
    expect(run("(21) 97777-6666", { ...own, linked: false })).toHaveLength(0);
    expect(run("o telefone do meu irmão é 21977776666")).toHaveLength(0);
  });
  it("não confunde o dado do próprio cliente, processo, data ou valor", () => {
    expect(run("meu pix é 529.982.247-25")).toHaveLength(0);
    expect(run("pode pagar no 11 98888-7777?")).toHaveLength(0);
    expect(run("paguei o processo 0001234-56.2024.5.02.0001 no dia 10/12/2026, R$ 1.500,00")).toHaveLength(0);
  });
});
