import { describe, expect, it } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { WaText, isJumboEmoji } from "@/modules/whatsapp/wa-format";

const html = (t: string) => renderToStaticMarkup(createElement(WaText, { text: t }));

describe("formatação de mensagens no estilo WhatsApp", () => {
  it("aplica negrito, itálico, riscado e monoespaçado", () => {
    expect(html("*oi* _tudo_ ~bem~ ```x```")).toBe("<strong>oi</strong> <em>tudo</em> <s>bem</s> <code class=\"rounded bg-black/5 px-1 font-mono text-[0.92em] dark:bg-white/10\">x</code>");
  });
  it("não formata asterisco no meio de palavra nem com espaço interno", () => {
    expect(html("2*3*4 e * solto *")).toBe("2*3*4 e * solto *");
  });
  it("transforma links em âncoras seguras e escapa HTML", () => {
    const out = html("veja https://exemplo.com.br/a?b=1. <script>");
    expect(out).toContain('href="https://exemplo.com.br/a?b=1"');
    expect(out).toContain('rel="noopener noreferrer nofollow"');
    expect(out).toContain("&lt;script&gt;");
  });
  it("reconhece mensagem só de emojis", () => {
    expect(isJumboEmoji("👍")).toBe(true);
    expect(isJumboEmoji("👍 ok")).toBe(false);
    expect(isJumboEmoji("👨‍👩‍👧")).toBe(true);
  });
});
