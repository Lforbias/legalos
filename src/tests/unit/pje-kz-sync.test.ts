import { describe, expect, it } from "vitest";
import { isKzTarget, KZ_PAINEL, KzApiError, KzPainelError, kzClientFor, kzCourtCode, kzDate, kzDocumentBlock, kzListPainel, kzPainelUserId, type KzClient, type KzTimelineItem } from "@/lib/robots/pje/kz-api";
import { hasNewClockInfo } from "@/server/judicial/communication-ingest";
import { buildKzContract, kzFileExtension, kzLooksLikeErrorPage } from "@/server/robots/pje-kz-sync";

describe("PJe trabalhista (pjekz)", () => {
  it("datas sem fuso são horário de Brasília", () => {
    expect(kzDate("2026-11-24T11:14:31.152525")?.toISOString()).toBe("2026-11-24T14:14:31.152Z");
    expect(kzDate("2023-11-01")?.toISOString()).toBe("2023-11-01T03:00:00.000Z");
    expect(kzDate("2026-11-24T11:14:31Z")?.toISOString()).toBe("2026-11-24T11:14:31.000Z");
    expect(kzDate(null)).toBeNull();
    expect(kzDate("lixo")).toBeNull();
  });

  it("só os TRTs usam esta leitura", () => {
    expect(isKzTarget("trt15-1g")).toBe(true);
    expect(isKzTarget("trt2-2g")).toBe(true);
    expect(isKzTarget("trf3-1g")).toBe(false);
    expect(kzCourtCode("trt15-1g")).toBe("TRT15");
  });

  it("nunca abre documento de intimação em aberto nem sigiloso", () => {
    expect(kzDocumentBlock({ id: 1, documento: true, infoExpedientes: { expediente: true, expedienteAberto: true } })).toBe("EXPEDIENTE_ABERTO");
    expect(kzDocumentBlock({ id: 1, documento: true, documentoSigiloso: true })).toBe("SIGILOSO");
    expect(kzDocumentBlock({ id: 1, documento: true, infoExpedientes: { expediente: true, expedienteAberto: false } })).toBeNull();
  });

  it("reconhece o formato pelo conteúdo", () => {
    expect(kzFileExtension(Buffer.from("%PDF-1.7"), "application/octet-stream")).toBe("pdf");
    expect(kzFileExtension(Buffer.from("<html>"), "text/html")).toBe("html");
    expect(kzFileExtension(Buffer.from([0x00, 0x01]), "application/zip")).toBeNull();
  });

  it("monta o contrato: movimentos, documentos salvos, pendentes, intimação em aberto e sigilosos", () => {
    const timeline: KzTimelineItem[] = [
      { id: 10, documento: false, titulo: "Distribuído por sorteio", data: "2023-11-01T10:00:00", codigoMovimentoCNJ: "26" },
      { id: 11, documento: true, titulo: "Petição Inicial", tipo: "Petição Inicial", data: "2023-11-01T10:05:00", nomeSignatario: "Fulana" },
      { id: 12, documento: true, titulo: "Intimação", tipo: "Intimação", data: "2026-11-30T09:00:00", infoExpedientes: { expediente: true, expedienteAberto: true } },
      { id: 13, documento: true, titulo: "Laudo", tipo: "Laudo", data: "2026-01-01T09:00:00", documentoSigiloso: true },
      { id: 14, documento: true, titulo: "Despacho", tipo: "Despacho", data: "2026-02-01T09:00:00", infoExpedientes: { expediente: false, expedienteAberto: false } },
      { id: 15, documento: false, titulo: "Movimento excluído", data: "2026-02-01T09:00:00", ativo: false },
    ];
    const c = buildKzContract({
      courtCode: "TRT15", degree: "1º grau", idPrefix: "g1", syncId: "robot_x", startedAt: new Date("2026-12-04T00:00:00Z"), number: "0011883-97.2023.5.15.0032",
      processo: { id: 1, numero: "0011883-97.2023.5.15.0032", classeJudicial: { descricao: "Ação Trabalhista - Rito Ordinário" }, distribuidoEm: "2023-11-01T10:00:00", labelStatusProcesso: "Distribuído", orgaoJulgador: { descricao: "1ª Vara" } },
      timeline,
      state: { documents: { "g1:doc:11": { status: "saved", fileName: "Petição Inicial (11).pdf", mediaType: "application/pdf", sizeBytes: 10, sha256: "a".repeat(64) } } },
      downloaded: new Map(),
      failed: new Map(),
    });
    expect(c.events.map((e) => e.externalId)).toEqual(["g1:mov:10", "g1:doc:11", "g1:doc:12", "g1:doc:13", "g1:doc:14"]);
    expect(c.events[0]!.occurredAt).toBe("2023-11-01T13:00:00.000Z");
    const byId = Object.fromEntries(c.documents.map((d) => [d.externalId, d]));
    expect(byId["g1:doc:11"]).toMatchObject({ retrievalStatus: "downloaded", sha256: "a".repeat(64) });
    expect(byId["g1:doc:12"]).toMatchObject({ retrievalStatus: "pending", error: { code: "EXPEDIENTE_ABERTO" } });
    expect(byId["g1:doc:13"]).toMatchObject({ retrievalStatus: "not_available" });
    expect(byId["g1:doc:14"]).toMatchObject({ retrievalStatus: "pending", error: null });
    expect(c.sync).toMatchObject({ status: "partial", counts: { events: 5, documents: 4, downloaded: 1, pending: 2, failed: 0 } });
    expect(c.process).toMatchObject({ court: { tribunal: "TRT15", system: "PJE" }, class: "Ação Trabalhista - Rito Ordinário", courtUnit: "1ª Vara" });
  });
});

describe("na dúvida, não abre e não finge sucesso", () => {
  const doc = (extra: Partial<KzTimelineItem>): KzTimelineItem => ({ id: 1, documento: true, ...extra });

  it("sem informação de expediente, ato do juízo não é baixado; petição da parte é", () => {
    for (const tipo of ["Intimação", "Notificação", "Despacho", "Sentença", "Decisão", "Citação"]) expect(kzDocumentBlock(doc({ tipo }))).toBe("EXPEDIENTE_INCERTO");
    expect(kzDocumentBlock(doc({}))).toBe("EXPEDIENTE_INCERTO");
    expect(kzDocumentBlock(doc({ tipo: "Petição Inicial" }))).toBeNull();
    expect(kzDocumentBlock(doc({ tipo: "Solicitação de Habilitação" }))).toBeNull();
    expect(kzDocumentBlock(doc({ tipo: "Procuração", infoExpedientes: { expediente: true } }))).toBe("EXPEDIENTE_INCERTO");
  });

  it("reconhece página de erro entregue no lugar do documento", () => {
    expect(kzLooksLikeErrorPage(Buffer.from("<html><title>Erro 500</title></html>"))).toBe(true);
    expect(kzLooksLikeErrorPage(Buffer.from('<form><input type="password"></form>'))).toBe(true);
    expect(kzLooksLikeErrorPage(Buffer.from("<html><body><p>DESPACHO. Intime-se.</p></body></html>"))).toBe(false);
    expect(kzLooksLikeErrorPage(Buffer.from("<html><body>Sessão encerrada.</body></html>"))).toBe(true);
    expect(kzLooksLikeErrorPage(Buffer.from(`<html><title>Ata - Cia Ferroviária</title><body>${"Aberta a audiência. ".repeat(60)}Sessão encerrada às 10h.</body></html>`))).toBe(false);
    expect(kzLooksLikeErrorPage(Buffer.from("<html><title>Erro material - retificação</title><body>Retifico.</body></html>"))).toBe(false);
  });

  it("página de erro ou de entrada com o tipo errado continua sendo reconhecida", () => {
    const octet = "application/octet-stream";
    expect(kzFileExtension(Buffer.from('\ufeff\n<!DOCTYPE html><title>Login</title>'), octet)).toBe("html");
    expect(kzFileExtension(Buffer.from("<peticao>texto</peticao>"), octet)).toBeNull();
    expect(kzLooksLikeErrorPage(Buffer.from('<?xml version="1.0"?><Error><Code>AccessDenied</Code></Error>'))).toBe(true);
    expect(kzLooksLikeErrorPage(Buffer.from('<form><input type="password"></form>'))).toBe(true);
    expect(kzLooksLikeErrorPage(Buffer.from('<?xml version="1.0"?><nfeProc><valor>1</valor></nfeProc>'))).toBe(false);
  });

  it("painel sem a lista na resposta é erro, não painel vazio", async () => {
    const client = (body: unknown) => ({ json: async () => body }) as unknown as KzClient;
    await expect(kzListPainel(client({ mensagem: "x" }), 1, KZ_PAINEL.EXPEDIENTES)).rejects.toBeInstanceOf(KzApiError);
    await expect(kzListPainel(client({ resultado: [], totalRegistros: 0 }), 1, KZ_PAINEL.EXPEDIENTES)).resolves.toMatchObject({ rows: [], complete: true });
  });

  it("só atualiza a intimação conhecida quando surge ciência ou prazo", () => {
    const before = "Expedida em 01/12/2026 10:00.\nCiência ainda não registrada no PJe.";
    const after = "Expedida em 01/12/2026 10:00.\nCiência registrada em 05/12/2026, 14:30.\nPrazo até 15/12/2026, 23:59.";
    expect(hasNewClockInfo(before, after)).toBe(true);
    expect(hasNewClockInfo(after, after)).toBe(false);
    expect(hasNewClockInfo(after, before)).toBe(false);
  });
});

describe("403: sessão encerrada ou bloqueio do firewall", () => {
  const refusal = async (headers: Record<string, string>, body: string) => {
    const res = { status: () => 403, ok: () => false, headers: () => headers, text: async () => body, dispose: async () => {} };
    const client = kzClientFor({ get: async () => res } as never, "https://pje.example.invalid");
    return client.json("/x").catch((e: unknown) => e as KzApiError);
  };
  it("página de bloqueio do firewall não é sessão vencida", async () => {
    expect(await refusal({ "content-type": "text/html" }, "<html>403 ERROR Request blocked.</html>")).toMatchObject({ status: 403, firewall: true });
  });
  it("403 do próprio PJe continua sendo tratado como sessão", async () => {
    expect(await refusal({ "content-type": "application/json" }, '{"mensagem":"Acesso negado"}')).toMatchObject({ status: 403, firewall: false });
  });
});

describe("painel do advogado que não responde", () => {
  const page = (opts: { url: string; calls?: [string, number][]; gotoFails?: boolean }) => {
    let listener: ((r: unknown) => void) | undefined;
    return {
      on: (_: string, fn: (r: unknown) => void) => { listener = fn; },
      off: () => {},
      url: () => opts.url,
      waitForResponse: () => Promise.reject(new Error("page.waitForResponse: Timeout 120000ms exceeded")),
      goto: async () => {
        for (const [url, status] of opts.calls ?? []) listener?.({ url: () => url, status: () => status });
        if (opts.gotoFails) throw new Error("net::ERR_TIMED_OUT");
      },
      evaluate: async () => ({ host: "pje.example.invalid", path: "/pjekz/x", title: "Aviso", headings: [], fields: [], buttons: ["Li e concordo"] }),
    } as never;
  };
  const run = async (p: never) => {
    const lines: string[] = [];
    const error = await kzPainelUserId(p, "https://pje.example.invalid", { onDiagnostic: async (l) => { lines.push(l); } }).catch((e: unknown) => e);
    return { error: error as KzPainelError, lines: lines.join("\n") };
  };

  it("diz o motivo e registra só a estrutura", async () => {
    const r = await run(page({ url: "https://pje.example.invalid/pjekz/aviso?token=abc", calls: [["https://pje.example.invalid/pje-comum-api/api/usuarios/12345?x=1", 200]] }));
    expect(r.error).toMatchObject({ refused: false, status: 0, message: "O painel do advogado no PJe não abriu: a tela do painel não respondeu a tempo." });
    expect(r.lines).toContain("HTTP 200 /pje-comum-api/api/usuarios/#");
    expect(r.lines).toContain("Li e concordo");
    expect(r.lines).not.toMatch(/12345|token/);
  });

  it("recusa do PJe ou volta à entrada não é só lentidão, e falha na abertura não deixa espera solta", async () => {
    expect((await run(page({ url: "https://pje.example.invalid/pjekz/x", calls: [["https://pje.example.invalid/pje-seguranca/api/token", 403]] }))).error).toMatchObject({ refused: true });
    expect((await run(page({ url: "https://pje.example.invalid/primeirograu/login.seam" }))).error).toMatchObject({ refused: true });
    expect((await run(page({ url: "about:blank", gotoFails: true }))).error).toBeInstanceOf(KzPainelError);
  });
});
