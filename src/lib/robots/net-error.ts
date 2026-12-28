import type { Page, Response } from "playwright-core";

/** Código de erro de rede do Chromium (ex.: net::ERR_HTTP2_PROTOCOL_ERROR) dentro da mensagem do Playwright. */
export function chromiumNetError(message: string): string | undefined {
  return message.match(/net::ERR_[A-Z0-9_]+/)?.[0];
}

/** Status da página que indica falha passageira ou de firewall, nunca uma tela do portal. */
export const isTransientStatus = (status: number) => status === 403 || status === 429 || status >= 500;

/** Mensagem do portal que fala de instabilidade, não de credencial nem de conta. */
export const isServiceMessage = (text: string) => /indispon[ií]|instabilidade|em manuten[cç][aã]o|service unavailable/i.test(text) && !/bloquead|excedeu|muitas tentativas|suspens/i.test(text);

type ResponseSource = { on(event: "response", listener: (response: Response) => void): unknown; off(event: "response", listener: (response: Response) => void): unknown };

/** Acompanha as páginas principais recebidas (página ou contexto): quantas chegaram e o status HTTP da última de cada aba. */
export function watchDocuments(source: ResponseSource) {
  let count = 0;
  const statuses = new Map<Page, number>();
  const listener = (response: Response) => {
    try {
      const request = response.request();
      if (!request.isNavigationRequest()) return;
      const frame = request.frame();
      const page = frame.page();
      if (frame !== page.mainFrame()) return;
      count += 1;
      statuses.set(page, response.status());
    } catch { /* quadro ou aba já fechados */ }
  };
  try { source.on("response", listener); } catch { /* contexto fechando */ }
  return {
    count: () => count,
    status: (page: Page) => statuses.get(page) ?? 0,
    stop: () => { try { source.off("response", listener); } catch { /* já fechado */ } },
  };
}
