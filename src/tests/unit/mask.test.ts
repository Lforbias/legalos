import { describe, expect, it } from "vitest";
import { maskCep, maskCpf, maskPhone } from "@/lib/format/mask";

describe("máscaras dos formulários", () => {
  it("formata CPF, CEP e telefone enquanto digita e descarta letras", () => {
    expect(maskCpf("52998224725")).toBe("529.982.247-25");
    expect(maskCpf("529a9")).toBe("529.9");
    expect(maskCep("01310100x")).toBe("01310-100");
    expect(maskPhone("11987654321")).toBe("(11) 98765-4321");
    expect(maskPhone("1134567890")).toBe("(11) 3456-7890");
    expect(maskPhone("5511987654321")).toBe("+55 (11) 98765-4321");
    expect(maskPhone("abc11")).toBe("11");
    expect(maskPhone(maskPhone("11987654321"))).toBe("(11) 98765-4321");
  });
});
