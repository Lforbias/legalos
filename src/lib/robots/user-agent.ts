/**
 * O Chromium sem janela (headless) se apresenta como "HeadlessChrome". O firewall dos PJe atrás do CloudFront (TRT2, TRT12,
 * TRT15…) responde 403 "Request blocked" a esse nome, de qualquer país; com o nome de um Chrome comum a página abre.
 * Testado em 03/12/2026: mesma máquina, mesma rede, só o User-Agent mudou (403 → 200).
 *
 * Mantém a versão real do Chromium e a plataforma Linux (a do servidor), para não contradizer o restante do navegador.
 */
export function browserUserAgent(chromiumVersion: string): string {
  const version = /^\d+(\.\d+)*$/.test(chromiumVersion.trim()) ? chromiumVersion.trim() : "140.0.0.0";
  const major = version.split(".")[0];
  return `Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${major}.0.0.0 Safari/537.36`;
}
