import { describe, expect, it } from "vitest";
import {
  bucketKey,
  defaultProjectionRange,
  fillProjectionSeries,
  listProjectionBuckets,
  parseProjectionRange,
  projectionGroup,
  weekStartMonday,
} from "@/lib/finance/projection-series";

describe("série de projeção de contas a pagar e a receber", () => {
  it("usa mês como agrupamento padrão e aceita ano, semana e dia", () => {
    expect(projectionGroup(undefined)).toBe("mes");
    expect(projectionGroup("xyz")).toBe("mes");
    expect(projectionGroup("ano")).toBe("ano");
    expect(projectionGroup("semana")).toBe("semana");
    expect(projectionGroup("dia")).toBe("dia");
  });

  it("o período padrão vai de hoje até daqui a 6 meses, inclusive datas futuras", () => {
    expect(defaultProjectionRange("2026-12-28")).toEqual({ from: "2026-12-28", to: "2027-06-28" });
    expect(parseProjectionRange("2027-01-01", "2027-03-31", "2026-12-28")).toEqual({ from: "2027-01-01", to: "2027-03-31" });
    expect(parseProjectionRange("2027-03-31", "2027-01-01", "2026-12-28")).toEqual({ error: "A data inicial precisa ser anterior ou igual à data final." });
  });

  it("a semana começa na segunda-feira, inclusive quando o dia é domingo", () => {
    expect(weekStartMonday("2026-12-28")).toBe("2026-12-28");
    expect(weekStartMonday("2026-12-27")).toBe("2026-12-21");
    expect(weekStartMonday("2027-01-03")).toBe("2026-12-28");
    expect(bucketKey("2027-01-03", "semana")).toBe("2026-12-28");
  });

  it("gera todos os pontos do intervalo, inclusive os vazios, e respeita o limite", () => {
    expect(listProjectionBuckets("2027-01-30", "2027-02-02", "dia")).toEqual([
      { key: "2027-01-30", label: "30/01/2027" },
      { key: "2027-01-31", label: "31/01/2027" },
      { key: "2027-02-01", label: "01/02/2027" },
      { key: "2027-02-02", label: "02/02/2027" },
    ]);
    expect(listProjectionBuckets("2026-12-28", "2027-01-10", "semana")).toEqual([
      { key: "2026-12-28", label: "28/12 a 03/01" },
      { key: "2027-01-04", label: "04/01 a 10/01" },
    ]);
    expect(listProjectionBuckets("2026-11-15", "2027-01-02", "mes")).toEqual([
      { key: "2026-11", label: "nov/26" },
      { key: "2026-12", label: "dez/26" },
      { key: "2027-01", label: "jan/27" },
    ]);
    expect(listProjectionBuckets("2026-06-01", "2028-01-01", "ano")).toEqual([
      { key: "2026", label: "2026" },
      { key: "2027", label: "2027" },
      { key: "2028", label: "2028" },
    ]);
    expect(listProjectionBuckets("2026-01-01", "2027-01-02", "dia")).toEqual({
      error: "Este período gera mais de 366 dias. Reduza o intervalo ou agrupe por um período maior.",
    });
  });

  it("soma o saldo em aberto no ponto do vencimento e deixa zero quando não há movimento", () => {
    const buckets = listProjectionBuckets("2027-01-01", "2027-03-31", "mes");
    if ("error" in buckets) throw new Error(buckets.error);
    const series = fillProjectionSeries(buckets, [
      { dueDate: "2027-01-10", kind: "RECEIVABLE", total: "200.00" },
      { dueDate: "2027-01-20", kind: "RECEIVABLE", total: "50.50" },
      { dueDate: "2027-01-15", kind: "PAYABLE", total: "80.00" },
      { dueDate: "2027-03-01", kind: "PAYABLE", total: "10.00" },
    ], "mes");
    expect(series.points.map((p) => [p.key, p.receivable, p.payable])).toEqual([
      ["2027-01", "250.50", "80.00"],
      ["2027-02", "0.00", "0.00"],
      ["2027-03", "0.00", "10.00"],
    ]);
    expect(series.receivableTotal).toBe("250.50");
    expect(series.payableTotal).toBe("90.00");
    expect(series.difference).toBe("160.50");
  });

  it("recusa data inexistente ou fora de faixa em vez de trocar pela padrão", () => {
    const error = { error: "Informe datas válidas, entre 2000 e 2100." };
    expect(parseProjectionRange("2027-02-30", undefined, "2026-12-28")).toEqual(error);
    expect(parseProjectionRange("abc", "2027-01-01", "2026-12-28")).toEqual(error);
    expect(parseProjectionRange("0000-01-01", "2027-01-01", "2026-12-28")).toEqual(error);
    expect(listProjectionBuckets("2027-01-01", "9999-12-31", "ano")).toEqual(error);
    expect(parseProjectionRange("", "", "2026-12-28")).toEqual({ from: "2026-12-28", to: "2027-06-28" });
  });
});
