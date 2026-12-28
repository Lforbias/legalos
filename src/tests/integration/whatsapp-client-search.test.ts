import { describe, expect, it } from "vitest";
import { createClient } from "@/server/services/client.service";
import { searchClientsForLink } from "@/server/services/whatsapp.service";
import { makeOrgWithOwner } from "./helpers";

const base = (name: string, document: string) => ({ type: "PERSON" as const, status: "ACTIVE" as const, name, tradeName: "", document, email: "", phone: "", birthDate: "", tags: "", notes: "", addressZip: "", addressStreet: "", addressNumber: "", addressComplement: "", addressDistrict: "", addressCity: "", addressState: "" });

describe("Chat: buscar cliente para vincular", () => {
  it("busca só por nome (sem números) e por CPF", async () => {
    const A = await makeOrgWithOwner("wacs-a");
    await createClient(A.ctx, base("Ana Mídia Teste", "529.982.247-25"));
    expect((await searchClientsForLink(A.ctx, "Ana Mídia")).map((c) => c.name)).toEqual(["Ana Mídia Teste"]);
    expect((await searchClientsForLink(A.ctx, "529.982")).map((c) => c.name)).toEqual(["Ana Mídia Teste"]);
  });
});
