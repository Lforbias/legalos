import { describe, expect, it } from "vitest";
import { diarioClock, expedienteClock, nextBusinessDay, parseExpedienteText, safest } from "@/lib/judicial/notice-clock";

describe("relógio da intimação", () => {
  it("lê ciência e prazo do texto do robô", () => {
    expect(parseExpedienteText("Expedida em 01/12/2026 10:00.\nCiência registrada em 05/12/2026 14:30.\nPrazo até 15/12/2026 23:59.")).toEqual({ cienciaEm: "2026-12-05", prazoAte: "2026-12-15" });
    expect(parseExpedienteText("Ciência ainda não registrada no PJe.")).toEqual({ cienciaEm: null, prazoAte: null });
  });

  it("ciência tácita: 10 dias corridos do envio; prazo no dia útil seguinte", () => {
    const c = expedienteClock({ sentOn: "2026-11-02", content: "Ciência ainda não registrada", today: "2026-11-09" });
    expect(c).toMatchObject({ state: "TACITA_PENDENTE", tacitDate: "2026-11-12", daysToTacit: 3, startDate: "2026-11-13" });
    const passed = expedienteClock({ sentOn: "2026-11-02", content: "", today: "2026-11-20" });
    expect(passed).toMatchObject({ state: "TACITA_OCORRIDA", intimationDate: "2026-11-12", daysToTacit: null });
  });

  it("tácita num sábado: prazo começa na segunda", () => {
    const c = expedienteClock({ sentOn: "2026-11-11", content: "", today: "2026-11-11" }); // 21/11/2026 é sábado
    expect(c.tacitDate).toBe("2026-11-21");
    expect(c.startDate).toBe("2026-11-23");
  });

  it("ciência registrada antes do 10º dia vale a data registrada", () => {
    const c = expedienteClock({ sentOn: "2026-11-02", content: "Ciência registrada em 04/11/2026 09:00.", today: "2026-11-05" });
    expect(c).toMatchObject({ state: "CIENCIA_REGISTRADA", intimationDate: "2026-11-04", startDate: "2026-11-05" });
  });

  it("diário: publica no dia útil seguinte à disponibilização e o prazo começa no próximo", () => {
    expect(diarioClock({ availableOn: "2026-11-06" })).toMatchObject({ intimationDate: "2026-11-09", startDate: "2026-11-10" }); // 06/11 sexta
  });

  it("recesso de fim de ano empurra o início para 21/01", () => {
    expect(nextBusinessDay("2026-12-19")).toBe("2027-01-21");
  });

  it("as duas vias com inícios diferentes: a mais cedo é a segura", () => {
    const d = diarioClock({ availableOn: "2026-11-03" });
    const e = expedienteClock({ sentOn: "2026-11-03", content: "", today: "2026-11-04" });
    const r = safest(d, e);
    expect(r.differs).toBe(true);
    expect(r.safe.via).toBe("diario");
  });
});
