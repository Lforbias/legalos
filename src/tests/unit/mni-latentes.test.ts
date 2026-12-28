import http from "node:http";
import type { AddressInfo } from "node:net";
import { describe, expect, it } from "vitest";
import { connectionDegree, degreeKey } from "@/lib/mni/degree";
import { decodeSoapBody } from "@/lib/mni/mtom";
import { postSoap } from "@/lib/mni/transport";
import { buildEntregarManifestacao, MniError, parseAvisosPendentes, parseConsultarProcesso, parseEntregarManifestacao, readAvisosPendentes } from "@/lib/mni/xml";
import { faultXml, semSucessoXml, soap } from "../fixtures/mni-samples";

const caught = (fn: () => unknown): MniError => {
  try { fn(); } catch (e) { return e as MniError; }
  throw new Error("esperava erro");
};

describe("MNI: defeitos latentes", () => {
  it("separa as chaves por grau sem mudar a do 1º", () => {
    const degree = (endpointUrl: string, label = "PJe") => connectionDegree({ endpointUrl, label });
    expect(degree("https://pje.trt15.jus.br/primeirograu/intercomunicacao")).toBe("1g");
    expect(degree("https://pje.trt15.jus.br/segundograu/intercomunicacao")).toBe("2g");
    expect(degree("https://pje2g.trf1.jus.br/pje/intercomunicacao")).toBe("2g");
    expect(degree("https://pje.x.jus.br/pje/intercomunicacao", "TJBA 2º grau")).toBe("2g");
    expect(degree("https://pje.x.jus.br/pje/intercomunicacao", "TRT5 2")).toBe("1g");
    expect(degreeKey("mni:5.05:1", "1g")).toBe("mni:5.05:1");
    expect(degreeKey("mni:5.05:1", "2g")).toBe("mni:5.05:1:2g");
    expect(degreeKey("x".repeat(300), "2g")).toHaveLength(200);
  });

  it("lê dataDisponibilizacao como elemento e conta aviso sem id", () => {
    const xml = soap(`<consultarAvisosPendentesResposta><sucesso>true</sucesso><aviso><idAviso>1</idAviso><tipoComunicacao>INT</tipoComunicacao><dataDisponibilizacao>20261016093000</dataDisponibilizacao></aviso><aviso tipoComunicacao="CIT"/></consultarAvisosPendentesResposta>`);
    const r = readAvisosPendentes(xml);
    expect(r.semId).toBe(1);
    expect(r.avisos[0]).toMatchObject({ idAviso: "1", tipo: "INTIMACAO" });
    expect(r.avisos[0]!.disponibilizadoEm?.toISOString()).toBe("2026-10-16T12:30:00.000Z");
    expect(() => parseAvisosPendentes(xml)).toThrow(/sem identificação/);
  });

  it("resposta sem processo é erro; vinculado herda o sigilo", () => {
    expect(() => parseConsultarProcesso(soap(`<consultarProcessoResposta><sucesso>true</sucesso></consultarProcessoResposta>`))).toThrow(/sem os dados do processo/);
    const p = parseConsultarProcesso(soap(`<consultarProcessoResposta><sucesso>true</sucesso><processo><documento idDocumento="1" nivelSigilo="3"><documentoVinculado idDocumento="2"/></documento></processo></consultarProcessoResposta>`));
    expect(p.documentos.map((d) => d.sigilo)).toEqual([3, 3]);
  });

  it("só recusa explícita é definitiva no protocolo", () => {
    expect(caught(() => parseEntregarManifestacao(faultXml)).notFiled).toBe(true);
    expect(caught(() => parseEntregarManifestacao(soap(`<Fault><faultstring>java.lang.NullPointerException</faultstring></Fault>`))).notFiled).toBe(false);
    expect(caught(() => parseConsultarProcesso(semSucessoXml)).notFiled).toBe(true);
    expect(caught(() => parseEntregarManifestacao("<html/>")).notFiled).toBe(false);
  });

  it("o peticionamento leva o namespace dos tipos", () => {
    expect(buildEntregarManifestacao({ document: "1", password: "2" }, "3", [], new Date())).toContain('xmlns="http://www.cnj.jus.br/tipos-servico-intercomunicacao-2.2.2"');
  });

  const binary = Buffer.from([0x25, 0x50, 0x44, 0x46, 0, 255, 13, 10, 45, 45]);
  const type = 'multipart/related; type="application/xop+xml"; start="<root@x>"; boundary="uuid:abc"';
  const mtom = Buffer.concat([
    Buffer.from(`\r\n--uuid:abc\r\nContent-Type: application/xop+xml\r\nContent-ID: <root@x>\r\n\r\n${soap(`<consultarProcessoResposta><sucesso>true</sucesso><processo><documento idDocumento="9"><conteudo><xop:Include xmlns:xop="http://www.w3.org/2004/08/xop/include" href="cid:doc%401"/></conteudo></documento></processo></consultarProcessoResposta>`)}\r\n--uuid:abc\r\nContent-Type: application/pdf\r\nContent-Transfer-Encoding: binary\r\nContent-ID: <doc@1>\r\n\r\n`),
    binary,
    Buffer.from("\r\n--uuid:abc--\r\n"),
  ]);

  it("monta o conteúdo de uma resposta MTOM/XOP pelo transporte; resposta cortada é erro", async () => {
    const server = http.createServer((_req, res) => { res.writeHead(200, { "content-type": type }); res.end(mtom); });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    try {
      const xml = await postSoap(`http://127.0.0.1:${(server.address() as AddressInfo).port}/x`, "<a/>");
      expect(parseConsultarProcesso(xml).documentos[0]!.content?.equals(binary)).toBe(true);
    } finally {
      await new Promise<void>((r) => server.close(() => r()));
    }
    expect(() => decodeSoapBody(type, mtom.subarray(0, mtom.length - 20))).toThrow(/MTOM/);
  });

  it("distingue falha antes do envio de falha depois", async () => {
    await expect(postSoap("http://127.0.0.1:1/x", "<a/>")).rejects.toMatchObject({ notFiled: true });
    const server = http.createServer((req) => req.socket.destroy());
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    try {
      await expect(postSoap(`http://127.0.0.1:${(server.address() as AddressInfo).port}/x`, "<a/>")).rejects.toMatchObject({ notFiled: false });
    } finally {
      await new Promise<void>((r) => server.close(() => r()));
    }
  });
});
