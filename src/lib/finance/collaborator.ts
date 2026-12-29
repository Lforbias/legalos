export const EMPLOYMENT_TYPES = ["CLT", "PJ", "SOCIO", "ESTAGIO", "OUTRO"] as const;
export type EmploymentType = (typeof EMPLOYMENT_TYPES)[number];
export const EMPLOYMENT_LABEL: Record<EmploymentType, string> = { CLT: "CLT", PJ: "PJ", SOCIO: "Sócio", ESTAGIO: "Estágio", OUTRO: "Outro" };
