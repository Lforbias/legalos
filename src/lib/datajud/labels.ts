const GRAUS: Record<string, string> = { G1: "1º grau", G2: "2º grau", GR: "Turma Recursal", JE: "Juizado Especial", TR: "Turma Recursal", SUP: "Tribunal Superior", TRU: "Turma de Uniformização", TEU: "Turma de Uniformização" };
export const grauLabel = (g: string | null) => (g ? (GRAUS[g] ?? g) : "Grau não informado");
