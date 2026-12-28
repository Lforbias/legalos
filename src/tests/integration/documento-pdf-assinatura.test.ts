import { describe, expect, it } from "vitest";
import { ValidationError } from "@/lib/permissions/check";
import { createClient } from "@/server/services/client.service";
import { getDocument } from "@/server/services/document.service";
import { createTemplate, generateFromTemplate, generatePdfFromDocument } from "@/server/services/template.service";
import { signaturePrefill } from "@/modules/signatures/prefill";
import { makeOrgWithOwner } from "./helpers";

describe("Contrato em Word → PDF → assinatura", () => {
  it("gera o PDF no mesmo cliente e o formulário de assinatura já vem preenchido", async () => {
    const A = await makeOrgWithOwner("docpdf");
    const client = await createClient(A.ctx, { type: "PERSON", status: "ACTIVE", name: "Maria Exemplo", tradeName: "", document: "", email: "", phone: "", birthDate: "", tags: "", notes: "", addressZip: "", addressStreet: "", addressNumber: "", addressComplement: "", addressDistrict: "", addressCity: "", addressState: "" });
    const tpl = await createTemplate(A.ctx, { name: "Contrato", body: "# CONTRATO\n\nContratante: {{cliente.nome}}." });
    const word = await generateFromTemplate(A.ctx, tpl.id, { clientId: client.id }, "Contrato Maria");
    const pdf = await generatePdfFromDocument(A.ctx, word.id);
    const { doc } = await getDocument(A.ctx, pdf.id);
    expect(doc).toMatchObject({ mimeType: "application/pdf", clientId: client.id, name: "Contrato Maria.pdf" });
    expect(await signaturePrefill(A.ctx, { documento: pdf.id })).toMatchObject({ clientId: client.id, defaultSigner: "Maria Exemplo", document: { id: pdf.id } });
    expect(await signaturePrefill(A.ctx, { cliente: client.id })).toMatchObject({ clientId: client.id, document: undefined });
    await expect(generatePdfFromDocument(A.ctx, pdf.id)).rejects.toBeInstanceOf(ValidationError);

    const incomplete = await createTemplate(A.ctx, { name: "Incompleto", body: "CPF: {{cliente.documento}}" });
    const w2 = await generateFromTemplate(A.ctx, incomplete.id, { clientId: client.id }, "Sem CPF");
    await expect(generatePdfFromDocument(A.ctx, w2.id)).rejects.toThrow(/PREENCHER/);
  });
});
