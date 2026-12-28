import { describe, expect, it } from "vitest";
import { formatDayTime } from "@/lib/dates/format";

describe("formatDayTime", () => {
  const now = new Date("2026-12-28T15:00:00Z");
  it("usa o fuso informado, não o do servidor", () => {
    expect(formatDayTime("2026-12-28T17:05:00Z", "America/Sao_Paulo", now)).toBe("hoje 14:05");
    expect(formatDayTime("2026-12-28T02:00:00Z", "America/Sao_Paulo", now)).toBe("ontem 23:00");
  });
});
