import { describe, expect, it } from "vitest";
import { chromiumNetError } from "@/lib/robots/net-error";

describe("código de erro de rede do Chromium", () => {
  it("lê o código inteiro, inclusive com números (TRF3/Akamai)", () => {
    expect(chromiumNetError("page.goto: net::ERR_HTTP2_PROTOCOL_ERROR at https://pje1g.trf3.jus.br/pje/login.seam")).toBe("net::ERR_HTTP2_PROTOCOL_ERROR");
    expect(chromiumNetError("net::ERR_CONNECTION_RESET")).toBe("net::ERR_CONNECTION_RESET");
    expect(chromiumNetError("Timeout 45000ms exceeded")).toBeUndefined();
  });
});
