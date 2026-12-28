import { describe, expect, it } from "vitest";
import { suggestedSlot } from "@/modules/agenda/schemas";

describe("horário sugerido para um compromisso novo", () => {
  const today = "2026-12-28"; // segunda-feira
  it("usa a próxima hora cheia, com 1 hora de duração", () => {
    expect(suggestedSlot({ today, hour: 14 })).toEqual({ date: today, startTime: "15:00", endTime: "16:00" });
    expect(suggestedSlot({ today, hour: 6 })).toEqual({ date: today, startTime: "09:00", endTime: "10:00" });
  });
  it("depois do expediente passa para o próximo dia útil", () => {
    expect(suggestedSlot({ today, hour: 19 })).toEqual({ date: "2026-12-29", startTime: "09:00", endTime: "10:00" });
    expect(suggestedSlot({ today: "2027-01-01", hour: 20 })).toEqual({ date: "2027-01-04", startTime: "09:00", endTime: "10:00" });
  });
  it("mantém o dia escolhido no calendário", () => {
    expect(suggestedSlot({ date: "2027-01-10", today, hour: 14 })).toEqual({ date: "2027-01-10", startTime: "09:00", endTime: "10:00" });
    expect(suggestedSlot({ date: today, today, hour: 22 })).toEqual({ date: today, startTime: "23:00", endTime: "" });
  });
});
