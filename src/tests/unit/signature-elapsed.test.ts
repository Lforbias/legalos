import { describe, expect, it } from "vitest";
import { elapsedLabel, hoursUntilDue, isSignatureOverdue, isSignatureVeryOverdue } from "@/lib/signatures/elapsed";

const H = 3_600_000;
const t0 = new Date("2026-12-10T12:00:00.000Z");
const after = (ms: number) => new Date(t0.getTime() + ms);

describe("assinaturas — contagem de tempo", () => {
  it("rótulo: minutos, horas (até 48 h) e dias", () => {
    expect(elapsedLabel(t0, after(20_000))).toBe("agora há pouco");
    expect(elapsedLabel(t0, after(40 * 60_000))).toBe("há 40 min");
    expect(elapsedLabel(t0, after(5 * H))).toBe("há 5 h");
    expect(elapsedLabel(t0, after(47 * H))).toBe("há 47 h");
    expect(elapsedLabel(t0, after(72 * H))).toBe("há 3 dias");
    expect(elapsedLabel(t0, after(-H))).toBe("agora há pouco"); // relógio adiantado não vira número negativo
  });

  it("atrasada só depois do prazo de cobrança, e só se estiver pendente", () => {
    const r = { status: "PENDING", sentAt: t0, remindAfterHours: 72 };
    expect(isSignatureOverdue(r, after(71 * H))).toBe(false);
    expect(isSignatureOverdue(r, after(72 * H))).toBe(true);
    expect(isSignatureOverdue({ ...r, status: "SIGNED" }, after(500 * H))).toBe(false);
    expect(isSignatureVeryOverdue(r, after(143 * H))).toBe(false);
    expect(isSignatureVeryOverdue(r, after(144 * H))).toBe(true);
  });

  it("cobrar de novo reinicia a contagem do prazo sem mexer no envio", () => {
    const r = { status: "PENDING", sentAt: t0, lastReminderAt: after(100 * H), remindAfterHours: 72 };
    expect(isSignatureOverdue(r, after(120 * H))).toBe(false); // 20 h depois da cobrança
    expect(isSignatureOverdue(r, after(172 * H))).toBe(true);
    expect(hoursUntilDue(r, after(120 * H))).toBe(52);
    expect(hoursUntilDue({ sentAt: t0, remindAfterHours: 24 }, after(30 * H))).toBe(-6);
  });
});
