/**
 * O que dizer sobre o vínculo com o tribunal. "Vinculado" só quando há fonte viva (robô ou Diário);
 * `covered` nulo = a cobertura não se aplica (encerrado, arquivado) ou não pôde ser lida: não se afirma nada.
 */
export function courtLinkState({ number, monitoring, covered }: { number: string | null; monitoring: boolean; covered: boolean | null }): "linked" | "uncovered" | "unlinked" | null {
  if (!number) return null;
  if (!monitoring) return "unlinked";
  if (covered === null) return null;
  return covered ? "linked" : "uncovered";
}
