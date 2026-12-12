import { describe, expect, it } from "vitest";
import { HISTORY_CSV_TEMPLATE, parseHistoryCsv } from "@/lib/whatsapp/history-csv";

const TZ = "America/Sao_Paulo";
const NOW = new Date("2026-12-08T12:00:00Z");

describe("parseHistoryCsv", () => {
  it("lê o modelo com ponto e vírgula e converte o horário do escritório", () => {
    const r = parseHistoryCsv(HISTORY_CSV_TEMPLATE, TZ, NOW);
    expect(r.errors).toEqual([]);
    expect(r.rows).toHaveLength(2);
    expect(r.rows[0]).toMatchObject({ waId: "5511987654321", name: "Maria Souza", fromMe: false, office: null });
    expect(r.rows[0]!.timestamp.toISOString()).toBe("2025-11-05T12:12:00.000Z");
    expect(r.rows[1]!.fromMe).toBe(true);
  });

  it("aceita cabeçalho com acentos, vírgula, hora separada e ISO", () => {
    const csv = 'Telefone,Data,Hora,Direção,Mensagem\n5511999998888,2025-01-02,08:05,Recebida,"Olá, tudo bem?"\n11999998888,2025-01-02T10:00:00Z,,enviada,Sim';
    const r = parseHistoryCsv(csv, TZ, NOW);
    expect(r.errors).toEqual([]);
    expect(r.rows[0]!.text).toBe("Olá, tudo bem?");
    expect(r.rows[0]!.timestamp.toISOString()).toBe("2025-01-02T11:05:00.000Z");
    expect(r.rows[1]!.timestamp.toISOString()).toBe("2025-01-02T10:00:00.000Z");
  });

  it("aponta linhas inválidas sem derrubar as demais", () => {
    const csv = "telefone;data;direcao;mensagem\n123;01/01/2025 10:00;recebida;oi\n11987654321;31/02/2025 10:00;recebida;oi\n11987654321;01/01/2025 10:00;talvez;oi\n11987654321;01/01/2025 10:00;recebida;\n11987654321;01/01/2030 10:00;recebida;futuro\n11987654321;01/01/2025 10:00;recebida;ok";
    const r = parseHistoryCsv(csv, TZ, NOW);
    expect(r.rows).toHaveLength(1);
    expect(r.errors.map((e) => e.line)).toEqual([2, 3, 4, 5, 6]);
  });

  it("recusa arquivo sem as colunas obrigatórias", () => {
    const r = parseHistoryCsv("nome;texto\nMaria;oi", TZ, NOW);
    expect(r.rows).toEqual([]);
    expect(r.errors[0]!.message).toMatch(/telefone, data, direcao/);
  });

  it("gera chaves estáveis e distingue mensagens repetidas no mesmo minuto", () => {
    const csv = "telefone;data;direcao;mensagem\n11987654321;01/01/2025 10:00;recebida;ok\n11987654321;01/01/2025 10:00;recebida;ok";
    const a = parseHistoryCsv(csv, TZ, NOW), b = parseHistoryCsv(csv, TZ, NOW);
    expect(a.rows[0]!.key).not.toBe(a.rows[1]!.key);
    expect(a.rows.map((x) => x.key)).toEqual(b.rows.map((x) => x.key));
  });

  it("lê o número do escritório quando a coluna existe", () => {
    const csv = "numero_escritorio;telefone;data;direcao;mensagem\n11 3333-4444;11987654321;01/01/2025 10:00;recebida;oi\n;11987654321;01/01/2025 10:01;recebida;oi\nabc;11987654321;01/01/2025 10:02;recebida;oi";
    const r = parseHistoryCsv(csv, TZ, NOW);
    expect(r.rows.map((x) => x.office)).toEqual(["551133334444", null]);
    expect(r.errors).toEqual([{ line: 4, message: "Número do escritório inválido." }]);
  });
});

describe("parseHistoryCsv — separador", () => {
  it("mantém vírgulas do texto em arquivo com ponto e vírgula (Excel não usa aspas)", () => {
    const r = parseHistoryCsv("telefone;data;direcao;mensagem\n11987654321;01/01/2025 10:00;recebida;Oi, doutora, tudo bem?", "America/Sao_Paulo", new Date("2026-12-08T12:00:00Z"));
    expect(r.rows[0]!.text).toBe("Oi, doutora, tudo bem?");
  });
});

describe("parseHistoryCsv — texto de outros sistemas", () => {
  it("remove meio-emoji e caractere nulo, que o banco recusa", () => {
    const r = parseHistoryCsv("telefone;data;direcao;mensagem\n11987654321;01/01/2025 10:00;recebida;Oi \uD83D fim\u0000 😀", "America/Sao_Paulo", new Date("2026-12-08T12:00:00Z"));
    expect(r.rows[0]!.text).toBe("Oi  fim 😀");
  });
});

describe("previewLine", () => {
  it("corta sem partir emoji", async () => {
    const { previewLine } = await import("@/lib/whatsapp/safe-preview");
    const text = `${"a".repeat(119)}📌 resto`;
    const p = previewLine(text);
    expect(p.endsWith("📌")).toBe(true);
    expect(p.isWellFormed()).toBe(true);
    expect(previewLine("curto\n\n texto")).toBe("curto texto");
  });
});
