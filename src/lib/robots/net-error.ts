/** Código de erro de rede do Chromium (ex.: net::ERR_HTTP2_PROTOCOL_ERROR) dentro da mensagem do Playwright. */
export function chromiumNetError(message: string): string | undefined {
  return message.match(/net::ERR_[A-Z0-9_]+/)?.[0];
}
