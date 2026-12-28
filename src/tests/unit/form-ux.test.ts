import { describe, expect, it } from "vitest";
import { isLeavingClick } from "@/components/forms/leaving-click";
import { calcPrazo } from "@/lib/calc/prazos";
import { deadlineLink } from "@/modules/calculos/deadline-link";
import { countKey, isDueDateStale, isPastDueDate } from "@/modules/deadlines/form-checks";

const current = "http://localhost:3000/clientes/novo";
const click = (o: Partial<Parameters<typeof isLeavingClick>[0]>) => isLeavingClick({ button: 0, modified: false, href: "http://localhost:3000/clientes", target: "", download: false, current, ...o });

describe("aviso de saída", () => {
  it("só pergunta quando o clique tira da tela", () => {
    expect(click({})).toBe(true);
    expect(click({ href: `${current}#endereco` })).toBe(false);
    expect(click({ target: "_blank" })).toBe(false);
    expect(click({ modified: true })).toBe(false);
    expect(click({ download: true })).toBe(false);
    expect(click({ href: "mailto:a@b.com" })).toBe(false);
  });
});

describe("alertas do prazo", () => {
  const v = { startDate: "2026-03-02", days: "15", countType: "BUSINESS" };
  it("data fatal fica desatualizada quando os dados da contagem mudam", () => {
    expect(isDueDateStale(countKey(v), countKey(v), "2026-03-23")).toBe(false);
    expect(isDueDateStale(countKey(v), countKey({ ...v, days: "5" }), "2026-03-23")).toBe(true);
    expect(isDueDateStale(null, countKey(v), "2026-03-23")).toBe(false);
    expect(isDueDateStale(countKey(v), countKey({ ...v, days: "5" }), "")).toBe(false);
  });
  it("data fatal anterior a hoje", () => {
    expect(isPastDueDate("2026-03-01", "2026-03-02")).toBe(true);
    expect(isPastDueDate("2026-03-02", "2026-03-02")).toBe(false);
    expect(isPastDueDate("", "2026-03-02")).toBe(false);
  });
});

describe("calculadora → novo prazo", () => {
  it("leva a mesma data mostrada no resultado", () => {
    const input = { actKey: "cpc-contestacao", intimacao: "2026-03-02" };
    const url = new URL(deadlineLink(input, calcPrazo({ ...input, hoje: "2026-03-02" }), "abc")!, current);
    expect(url.pathname).toBe("/prazos/novo");
    expect(Object.fromEntries(url.searchParams)).toMatchObject({ processo: "abc", titulo: "Contestação", ciencia: "2026-03-02", dias: "15", contagem: "BUSINESS", fatal: "2026-03-23" });
  });
});
