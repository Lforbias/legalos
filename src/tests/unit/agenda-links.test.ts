import { describe, expect, it } from "vitest";
import { personTasksHref, personWeekDeadlinesHref, tasksHref } from "@/lib/agenda-links";
import { todayYmd } from "@/lib/dates/ymd";

const q = (href: string) => Object.fromEntries(new URL(href, "http://x").searchParams);

describe("endereços da Agenda usados pelos cartões", () => {
  it("leva o filtro da pessoa e o período que o número conta", () => {
    expect(q(personTasksHref("u1"))).toEqual({ visao: "lista", tipos: "TASK", periodo: "todos", responsavel: "u1" });
    expect(q(personWeekDeadlinesHref("u1", "2026-12-27"))).toEqual({ visao: "lista", tipos: "DEADLINE", data: "2026-12-27", ate: "2027-01-03", responsavel: "u1" });
  });

  it("/tarefas repassa responsável e atrasadas", () => {
    expect(q(tasksHref({ responsavel: "u1" }, "2026-12-27"))).toMatchObject({ responsavel: "u1", periodo: "todos" });
    expect(q(tasksHref({ atrasadas: "1" }, "2027-01-01"))).toMatchObject({ ate: "2026-12-31", atrasados: "1" });
    expect(q(tasksHref({}, "2026-12-27"))).toEqual({ visao: "lista", tipos: "TASK", periodo: "todos" });
  });

  it("à noite, 'hoje' no fuso do escritório ainda é o mesmo dia", () => {
    expect(todayYmd("America/Sao_Paulo", new Date("2027-01-01T01:30:00Z"))).toBe("2026-12-31");
  });
});
