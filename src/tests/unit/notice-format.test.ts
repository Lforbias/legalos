import { describe, expect, it } from "vitest";
import { noticeParagraphs } from "@/lib/notices/format-text";

const words = (t: string) => t.split(/\s+/).filter(Boolean);

describe("leitura da publicação", () => {
  it("separa rótulos e abertura sem mexer nas palavras", () => {
    const raw = "Processo: 0000000-00.2026.8.26.0000 Órgão: 1ª Vara DESPACHO Vistos. Intime-se.";
    const p = noticeParagraphs(raw);
    expect(p.length).toBeGreaterThan(2);
    expect(words(p.join(" "))).toEqual(words(raw));
  });

  it("tira a marcação HTML e decodifica entidades", () => {
    expect(noticeParagraphs("<p>Fica a parte <b>intimada</b>.</p><p>Prazo de 5&nbsp;dias &amp; custas.</p>")).toEqual(["Fica a parte intimada .", "Prazo de 5 dias & custas."]);
  });

  it("divide parágrafo longo depois do ponto, sem perder texto", () => {
    const raw = "A parte autora deverá juntar os documentos no prazo legal. ".repeat(30).trim();
    const p = noticeParagraphs(raw);
    expect(p.length).toBeGreaterThan(1);
    expect(p.join(" ")).toBe(raw);
  });
});
