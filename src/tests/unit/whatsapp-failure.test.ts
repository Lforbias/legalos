import { describe, expect, it } from "vitest";
import { explainWhatsappFailure } from "@/lib/whatsapp/failure";

describe("explainWhatsappFailure", () => {
  it("número sem WhatsApp", () => {
    const f = explainWhatsappFailure({ code: 131026 });
    expect(f.kind).toBe("NO_WHATSAPP");
    expect(f.message).toMatch(/não recebe mensagens pelo WhatsApp/);
  });
  it("fora da janela de 24 h aponta para os modelos", () => {
    const f = explainWhatsappFailure({ code: 131047 });
    expect(f.kind).toBe("OUT_OF_WINDOW");
    expect(f.message).toMatch(/modelo de mensagem aprovado/);
  });
  it("limites e bloqueios", () => {
    for (const code of [131048, 131056, 130429, 131049]) expect(explainWhatsappFailure({ code }).kind).toBe("RATE_LIMIT");
    expect(explainWhatsappFailure({ code: 131030 }).kind).toBe("NOT_ALLOWED");
    expect(explainWhatsappFailure({ code: 131031 }).kind).toBe("BLOCKED");
  });
  it("modelo inexistente ou com variáveis erradas", () => {
    for (const code of [132000, 132001, 132012, 132015, 132016]) expect(explainWhatsappFailure({ code }).kind).toBe("TEMPLATE");
  });
  it("token recusado (código ou HTTP 401)", () => {
    expect(explainWhatsappFailure({ code: 190 }).kind).toBe("AUTH");
    expect(explainWhatsappFailure({ status: 401 }).kind).toBe("AUTH");
  });
  it("sem conta, desligado, QR desconectado e rede", () => {
    expect(explainWhatsappFailure({ message: "O WhatsApp ainda não foi conectado neste escritório." }).kind).toBe("NO_ACCOUNT");
    expect(explainWhatsappFailure({ message: "O WhatsApp está desligado neste escritório." }).message).toMatch(/desligado/);
    expect(explainWhatsappFailure({ message: "Sessão do QR desconectada" }).message).toMatch(/QR-Code/);
    expect(explainWhatsappFailure({ message: "Não foi possível falar com a Meta (rede ou tempo esgotado)." }).kind).toBe("NETWORK");
  });
  it("desconhecido cai na mensagem genérica com o texto original", () => {
    const f = explainWhatsappFailure({ code: 99999, message: "algo estranho" });
    expect(f.kind).toBe("OTHER");
    expect(f.message).toContain("algo estranho");
    expect(explainWhatsappFailure(null).kind).toBe("OTHER");
  });
});
