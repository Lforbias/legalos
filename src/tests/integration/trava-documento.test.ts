import JSZip from "jszip";
import { describe, expect, it } from "vitest";
import { db } from "@/lib/db/client";
import { checkOutgoingDocument } from "@/server/services/outgoing-document.service";
import { addMember, makeOrgWithOwner } from "./helpers";

const docx = async (text: string) => {
  const zip = new JSZip();
  zip.file("word/document.xml", `<w:document><w:p><w:t>${text}</w:t></w:p></w:document>`);
  return zip.generateAsync({ type: "nodebuffer" });
};
const MARINA = "52998224725";
const CARLOS = "11144477735";
const FORA = "12345678909";

describe("Trava do documento enviado à pessoa errada", () => {
  it("segura só o CPF de outro cliente do mesmo escritório", async () => {
    const a = await makeOrgWithOwner("trava");
    const b = await makeOrgWithOwner("trava-alheio");
    const make = (organizationId: string, name: string, document: string | null) => db.client.create({ data: { organizationId, type: "PERSON", name, document } });
    const marina = await make(a.org.id, "Marina", MARINA);
    const semCpf = await make(a.org.id, "Sem CPF", null);
    const carlos = await make(a.org.id, "Carlos Menezes", CARLOS);
    await make(b.org.id, "De outro escritório", FORA);
    const check = async (text: string, clientId: string | null = marina.id, ctx = a.ctx) => checkOutgoingDocument(ctx, clientId, "docx", await docx(text));

    const held = await check("Termo de Carlos, CPF 111.444.777-35");
    expect(held.held?.message).toBe("Envio segurado: este arquivo traz o CPF de Carlos Menezes e a conversa é de Marina.");
    expect(held.held?.otherClientIds).toEqual([carlos.id]);
    expect(await check("Marina CPF 529.982.247-25 e testemunha 111.444.777-35")).toEqual({ held: null, warning: null });
    expect(await check("CPF 123.456.789-09 (não é cliente daqui)")).toEqual({ held: null, warning: null });
    expect((await check("CPF 111.444.777-35", null)).warning).toContain("sem conferência");
    expect((await check("CPF 111.444.777-35", semCpf.id)).warning).toContain("sem conferência");
    // conversa apontando para cliente de outro escritório não revela nada
    expect((await check("CPF 111.444.777-35", marina.id, b.ctx)).held).toBeNull();
    expect((await checkOutgoingDocument(a.ctx, marina.id, "xlsx", Buffer.from("x"))).warning).toContain("formato");
    expect(await checkOutgoingDocument(a.ctx, marina.id, "mp4", Buffer.from("x"))).toEqual({ held: null, warning: null });
    const lawyer = await addMember(a.org.id, "LAWYER");
    const blind = { ...lawyer.ctx, permissions: new Set([...lawyer.ctx.permissions].filter((x) => x !== "clients:read")) };
    expect((await check("CPF 111.444.777-35", marina.id, blind)).held?.message).toContain("outro cliente do escritório");
  });
});
