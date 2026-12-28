import { describe, expect, it } from "vitest";
import {
  FACE_ENGINE, challengeDone, faceMatchBand, frameGuidance, frameScore, livenessVerdict, parseFaceReport, pickChallenges, similarityToScore, type FrameReading,
} from "@/lib/signatures/face";

const ok: FrameReading = { box: [220, 120, 200, 240], faces: 1, frameWidth: 640, frameHeight: 480, brightness: 130, yaw: 3, pitch: -2 };

describe("selfie guiada: orientação do enquadramento", () => {
  it("aceita um rosto centralizado, de frente e com luz", () => {
    expect(frameGuidance(ok)).toEqual({ ok: true, message: "Rosto bem enquadrado. Segure assim." });
  });
  it("orienta em cada problema, na ordem: sem rosto, mais de um, escuro, claro, longe, perto, fora do centro, de lado", () => {
    expect(frameGuidance({ ...ok, box: null, faces: 0 }).message).toMatch(/Não encontrei/);
    expect(frameGuidance({ ...ok, faces: 2 }).message).toMatch(/mais de um rosto/);
    expect(frameGuidance({ ...ok, brightness: 30 }).message).toMatch(/escuro/);
    expect(frameGuidance({ ...ok, brightness: 250 }).message).toMatch(/Luz forte/);
    expect(frameGuidance({ ...ok, box: [300, 200, 60, 70] }).message).toMatch(/Aproxime/);
    expect(frameGuidance({ ...ok, box: [50, 10, 560, 460] }).message).toMatch(/Afaste/);
    expect(frameGuidance({ ...ok, box: [0, 120, 200, 240] }).message).toMatch(/Centralize/);
    expect(frameGuidance({ ...ok, yaw: 35 }).message).toMatch(/de frente/);
    expect(frameGuidance({ ...ok, pitch: -30 }).message).toMatch(/de frente/);
  });
  it("só pontua quadros bons; o maior rosto vence", () => {
    expect(frameScore({ ...ok, yaw: 40 })).toBe(0);
    expect(frameScore(ok)).toBe(200 * 240);
    expect(frameScore({ ...ok, box: [210, 110, 230, 270] })).toBeGreaterThan(frameScore(ok));
  });
});

describe("selfie guiada: movimentos e prova de vida", () => {
  it("piscar e virar para qualquer lado contam; olhar de frente ou abrir a boca não", () => {
    expect(challengeDone("BLINK", ["facing center", "blink left eye"])).toBe(true);
    expect(challengeDone("BLINK", ["facing center", "mouth 40% open"])).toBe(false);
    expect(challengeDone("TURN", ["facing left"])).toBe(true);
    expect(challengeDone("TURN", ["facing right"])).toBe(true);
    expect(challengeDone("TURN", ["facing center", "blink right eye"])).toBe(false);
  });
  it("a ordem dos movimentos é sorteada e sempre traz os dois", () => {
    expect(pickChallenges(() => 0.1)).toEqual(["BLINK", "TURN"]);
    expect(pickChallenges(() => 0.9)).toEqual(["TURN", "BLINK"]);
  });
  it("PASSED exige os dois movimentos e rosto real; WEAK se a leitura passiva é baixa; SKIPPED se faltou movimento", () => {
    const base = { requested: ["BLINK", "TURN"] as const, done: ["TURN", "BLINK"] as const };
    expect(livenessVerdict({ ...base, realScore: 90, liveScore: 80 })).toBe("PASSED");
    expect(livenessVerdict({ ...base, realScore: null, liveScore: null })).toBe("PASSED");
    expect(livenessVerdict({ ...base, realScore: 20, liveScore: 90 })).toBe("WEAK");
    expect(livenessVerdict({ requested: ["BLINK", "TURN"], done: ["BLINK"], realScore: 90, liveScore: 90 })).toBe("SKIPPED");
    expect(livenessVerdict({ requested: [], done: [], realScore: 90, liveScore: 90 })).toBe("SKIPPED");
  });
});

describe("selfie guiada: comparação com o documento", () => {
  it("converte similaridade em nota inteira de 0 a 100", () => {
    expect(similarityToScore(0.734)).toBe(73);
    expect(similarityToScore(1.4)).toBe(100);
    expect(similarityToScore(-0.2)).toBe(0);
    expect(similarityToScore(Number.NaN)).toBe(0);
  });
  it("faixas: 70+ provável, 50–69 incerta, abaixo disso diferente, sem nota = não comparou", () => {
    expect(faceMatchBand(70)).toBe("LIKELY");
    expect(faceMatchBand(69)).toBe("UNCERTAIN");
    expect(faceMatchBand(50)).toBe("UNCERTAIN");
    expect(faceMatchBand(49)).toBe("UNLIKELY");
    expect(faceMatchBand(null)).toBe("UNAVAILABLE");
  });
});

describe("selfie guiada: relatório enviado pelo navegador", () => {
  const good = { engine: FACE_ENGINE, liveness: "PASSED", challenges: ["BLINK", "TURN"], realScore: 91, liveScore: 77, matchScore: 64 };
  it("aceita o relatório válido", () => {
    expect(parseFaceReport(JSON.stringify(good))).toEqual(good);
    expect(parseFaceReport(JSON.stringify({ ...good, matchScore: null, realScore: null, liveScore: null }))?.matchScore).toBeNull();
  });
  it("descarta o que não é do formato (sem derrubar o envio): ausente, JSON quebrado, nota fora da faixa, campo estranho de tipo errado, grande demais", () => {
    expect(parseFaceReport(null)).toBeNull();
    expect(parseFaceReport("")).toBeNull();
    expect(parseFaceReport("{nope")).toBeNull();
    expect(parseFaceReport(JSON.stringify({ ...good, matchScore: 101 }))).toBeNull();
    expect(parseFaceReport(JSON.stringify({ ...good, liveness: "OK" }))).toBeNull();
    expect(parseFaceReport(JSON.stringify({ ...good, challenges: ["BLINK", "TURN", "BLINK"] }))).toBeNull();
    expect(parseFaceReport("x".repeat(2001))).toBeNull();
  });
});
