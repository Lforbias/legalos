/** Assinatura "*Nome*" no começo da mensagem enviada por uma pessoa. */
export function cleanSenderName(name: string | null | undefined): string {
  return (name ?? "").replace(/[*\r\n]+/g, " ").replace(/\s+/g, " ").trim();
}

/** Texto em negrito que abre a mensagem, sozinho na linha ("*Ana Lima*", "*Ana:*"). */
export function leadingBoldLine(text: string): string | null {
  return /^\s*\*([^*\n]+)\*[ \t]*:?[ \t]*(?:\n|$)/.exec(text)?.[1] ?? null;
}

const norm = (s: string) => cleanSenderName(s).replace(/:$/, "").trim().toLocaleLowerCase("pt-BR");

/** A linha em negrito é o nome (completo ou só o primeiro) de alguém da equipe? */
export function isTeamSignature(line: string, names: string[]): boolean {
  const l = norm(line);
  return names.some((n) => norm(n) === l || norm(n).split(" ")[0] === l);
}
