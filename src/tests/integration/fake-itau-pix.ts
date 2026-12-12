import https from "node:https";
import type { AddressInfo } from "node:net";
import type { TLSSocket } from "node:tls";
import { gzipSync } from "node:zlib";
import forge from "node-forge";
import { dueFactor, lineFromBarcode, mod11Barcode } from "@/lib/boleto/febraban";

/**
 * Servidor que IMITA a API Pix do Itaú (só para testes), com mTLS de verdade: exige certificado de cliente assinado
 * pela CA de teste. Não prova compatibilidade com o Itaú real: confere o que o LegalOS envia e como reage.
 */
type Pem = { cert: string; key: string };

function makeCert(cn: string, opts: { issuer?: { cert: forge.pki.Certificate; key: forge.pki.rsa.PrivateKey }; ca?: boolean; ip?: string; days?: number }): Pem & { obj: forge.pki.Certificate; priv: forge.pki.rsa.PrivateKey } {
  const keys = forge.pki.rsa.generateKeyPair(2048);
  const c = forge.pki.createCertificate();
  c.publicKey = keys.publicKey;
  c.serialNumber = `0${Math.floor(Math.random() * 1e12).toString(16)}`;
  c.validity.notBefore = new Date(Date.now() - 3600_000);
  c.validity.notAfter = new Date(Date.now() + (opts.days ?? 365) * 86400_000);
  const attrs = [{ name: "commonName", value: cn }];
  c.setSubject(attrs);
  c.setIssuer(opts.issuer ? opts.issuer.cert.subject.attributes : attrs);
  const ext: object[] = [{ name: "basicConstraints", cA: !!opts.ca }];
  if (opts.ip) ext.push({ name: "subjectAltName", altNames: [{ type: 7, ip: opts.ip }, { type: 2, value: "localhost" }] });
  c.setExtensions(ext);
  c.sign(opts.issuer?.key ?? keys.privateKey, forge.md.sha256.create());
  return { cert: forge.pki.certificateToPem(c), key: forge.pki.privateKeyToPem(keys.privateKey), obj: c, priv: keys.privateKey };
}

export type FakeCob = { txid: string; kind: "cob" | "cobv"; status: string; body: Record<string, unknown>; pix: { endToEndId: string; txid: string; valor: string; horario: string }[]; criacao: string };
export type FakeBoleto = { id: string; ourNumber: string; beneficiaryId: string; wallet: string; txid: string; valueCents: number; dueDate: string; status: "EM ABERTO" | "PAGO" | "BAIXADO"; paidCents?: number; barcode: string; line: string; body: Record<string, unknown> };
export type FakeReq = { method: string; path: string; body: unknown; auth?: string; apikey?: string; clientCn?: string };

export function startFakeItauPix() {
  const ca = makeCert("CA de teste Itaú", { ca: true });
  const server = makeCert("127.0.0.1", { issuer: { cert: ca.obj, key: ca.priv }, ip: "127.0.0.1" });
  const client = makeCert("ESCRITORIO TESTE:12345678000199", { issuer: { cert: ca.obj, key: ca.priv } });
  const stranger = makeCert("NAO EMITIDO PELO ITAU", {}); // autoassinado: o servidor recusa no mTLS

  const cobs = new Map<string, FakeCob>();
  const pixByE2e = new Map<string, FakeCob["pix"][number]>();
  const webhooks = new Map<string, string>();
  const requests: FakeReq[] = [];
  const creds = { clientId: "client-id-teste-0001", clientSecret: "client-secret-teste-0001" };
  const statementCreds = { clientId: "extrato-id-teste-0002", clientSecret: "extrato-secret-teste-0002" };
  /** Lançamentos do extrato simulado; `format` troca o formato da resposta (o real não é documentado). */
  const statement = { format: "en" as "en" | "pt" | "weird", pageBase: 0, entries: [] as { id?: string; date: string; cents: number; credit: boolean; description: string }[] };
  const state = { down: false, tokenCount: 0, omitCopiaECola: false, webhookPut: "ok" as "ok" | "timeout" | "timeout-but-saved" | "unavailable" };
  let n = 0;
  const boletos = new Map<string, FakeBoleto>(); // por nosso número
  const bstate = { createMode: "ok" as "ok" | "reject" | "no-line" };

  const srv = https.createServer({ key: server.key, cert: server.cert, ca: [ca.cert], requestCert: true, rejectUnauthorized: true }, (req, res) => {
    let raw = "";
    req.on("data", (c) => (raw += c));
    req.on("end", () => {
      const url = new URL(req.url ?? "/", "https://x");
      const path = url.pathname;
      const peer = (req.socket as TLSSocket).getPeerCertificate();
      let body: unknown = null;
      try { body = raw ? JSON.parse(raw) : null; } catch { body = Object.fromEntries(new URLSearchParams(raw)); }
      requests.push({ method: req.method ?? "", path, body, auth: req.headers.authorization, apikey: req.headers["x-itau-apikey"] as string | undefined, clientCn: peer?.subject?.CN as string | undefined });
      let m0: RegExpMatchArray | null = null;
      const send = (status: number, json: unknown) => { res.writeHead(status, { "content-type": "application/json" }); res.end(JSON.stringify(json)); };
      if (state.down) return send(503, { title: "Serviço indisponível", detail: "tente mais tarde" });

      if (req.method === "POST" && path === "/token") {
        const f = body as Record<string, string>;
        const okCreds = (f.client_id === creds.clientId && f.client_secret === creds.clientSecret) || (f.client_id === statementCreds.clientId && f.client_secret === statementCreds.clientSecret);
        if (f.grant_type !== "client_credentials" || !okCreds) return send(401, { error: "invalid_client", error_description: "Credenciais inválidas" });
        state.tokenCount++;
        return send(200, { access_token: `tok-${state.tokenCount}`, token_type: "Bearer", expires_in: 300 });
      }
      if (!/^Bearer tok-\d+$/.test(req.headers.authorization ?? "")) return send(401, { title: "Não autorizado", detail: "token inválido" });
      // ---- extrato ----
      if (req.method === "GET" && (m0 = path.match(/^\/statement\/v1\/statements\/(\d{12})$/))) {
        if (req.headers["x-itau-apikey"] !== statementCreds.clientId) return send(403, { message: "apikey inválida" });
        const start = url.searchParams.get("start_date") ?? "";
        const end = url.searchParams.get("end_date") ?? "";
        const size = Number(url.searchParams.get("page_size"));
        const page = Number(url.searchParams.get("page"));
        if (url.searchParams.get("type") !== "current_account" || !start || !end || !size) return send(400, { message: "parâmetros inválidos" });
        if (page < statement.pageBase) return send(400, { message: "page inválida" });
        const all = statement.entries.filter((e) => e.date >= start && e.date <= end);
        const idx = page - statement.pageBase;
        const slice = all.slice(idx * size, idx * size + size);
        const totalPages = Math.max(1, Math.ceil(all.length / size));
        let payload: unknown;
        if (statement.format === "en") {
          payload = { data: [{ balance_type: "SALDO", description: "SALDO ANTERIOR", date: start, amount: 999 }, ...slice.map((e) => ({ transaction_id: e.id, transaction_date: `${e.date}T00:00:00`, amount: (e.cents / 100).toFixed(2), credit_debit_type: e.credit ? "CREDITO" : "DEBITO", description: e.description }))], pagination: { page, page_size: size, total_pages: totalPages } };
        } else if (statement.format === "pt") {
          payload = { dados: { lancamentos: slice.map((e) => ({ data_lancamento: e.date.split("-").reverse().join("/"), valor: `${e.credit ? "" : "-"}${(e.cents / 100).toFixed(2).replace(".", ",")}`, descricao: e.description })) } };
        } else {
          payload = { data: slice.map((e) => ({ when: e.date, how_much: e.cents })) };
        }
        res.writeHead(200, { "content-type": "application/json", "content-encoding": req.headers["accept-encoding"]?.includes("gzip") ? "gzip" : "identity" });
        const raw = Buffer.from(JSON.stringify(payload));
        res.end(req.headers["accept-encoding"]?.includes("gzip") ? gzipSync(raw) : raw);
        return;
      }
      // ---- boleto com Pix ----
      if (req.method === "POST" && path === "/bolecode/v2/boletos_pix") {
        const b = body as { etapa_processo_boleto?: string; beneficiario?: { id_beneficiario?: string }; dado_boleto?: { codigo_carteira?: string; valor_total_titulo?: string; pagador?: { pessoa?: { nome_pessoa?: string } }; dados_individuais_boleto?: { numero_nosso_numero?: string; data_vencimento?: string; valor_titulo?: string }[] }; dados_qrcode?: { chave?: string } };
        const ind = b?.dado_boleto?.dados_individuais_boleto?.[0];
        if (bstate.createMode === "reject") return send(422, { codigo: "422", mensagem: "Dados inválidos", campos: [{ campo: "id_beneficiario", mensagem: "beneficiario nao encontrado" }] });
        if (!b?.beneficiario?.id_beneficiario || !/^\d{12}$/.test(b.beneficiario.id_beneficiario)) return send(400, { mensagem: "id_beneficiario invalido" });
        if (!ind?.numero_nosso_numero || !/^\d{8}$/.test(ind.numero_nosso_numero) || !/^\d{17}$/.test(String(ind.valor_titulo))) return send(400, { mensagem: "dados do titulo invalidos" });
        if (!b.dados_qrcode?.chave) return send(400, { mensagem: "chave pix obrigatoria" });
        const cents = Number(ind.valor_titulo);
        const free = `${b.dado_boleto!.codigo_carteira}${ind.numero_nosso_numero}0${b.beneficiario.id_beneficiario.slice(0, 4)}${b.beneficiario.id_beneficiario.slice(4, 11).slice(-5)}${b.beneficiario.id_beneficiario.slice(11)}000`.slice(0, 25);
        const no = `3419${dueFactor(ind.data_vencimento!)}${String(cents).padStart(10, "0")}${free}`;
        const barcode = `${no.slice(0, 4)}${mod11Barcode(no)}${no.slice(4)}`;
        const line = lineFromBarcode(barcode);
        if (b.etapa_processo_boleto === "simulacao") return send(200, { data: { dado_boleto: { dados_individuais_boleto: [{ numero_linha_digitavel: line, codigo_barras: barcode }] } } });
        if (boletos.has(ind.numero_nosso_numero)) return send(409, { mensagem: "nosso numero ja utilizado" });
        const txid = `BOLECODE${ind.numero_nosso_numero}${String(++n).padStart(6, "0")}`.padEnd(26, "0");
        const fb: FakeBoleto = { id: `${b.beneficiario.id_beneficiario}${b.dado_boleto!.codigo_carteira}${ind.numero_nosso_numero}`, ourNumber: ind.numero_nosso_numero, beneficiaryId: b.beneficiario.id_beneficiario, wallet: String(b.dado_boleto!.codigo_carteira), txid, valueCents: cents, dueDate: ind.data_vencimento!, status: "EM ABERTO", barcode, line, body: b as Record<string, unknown> };
        boletos.set(fb.ourNumber, fb);
        cobs.set(txid, { txid, kind: "cobv", status: "ATIVA", body: { valor: { original: (cents / 100).toFixed(2) }, chave: b.dados_qrcode.chave }, pix: [], criacao: new Date().toISOString() });
        if (bstate.createMode === "no-line") return send(202, { data: { mensagem: "em processamento" } });
        return send(200, { data: { beneficiario: b.beneficiario, dado_boleto: { dados_individuais_boleto: [{ id_boleto_individual: `b-${fb.ourNumber}`, numero_nosso_numero: fb.ourNumber, codigo_barras: barcode, numero_linha_digitavel: line }] }, dados_qrcode: { txid, emv: emv(txid), base64: "iVBORw0KGgo=" } } });
      }
      if (req.method === "GET" && path === "/consulta/v2/boletos") {
        const fb = boletos.get(url.searchParams.get("nosso_numero") ?? "");
        if (!fb || fb.beneficiaryId !== url.searchParams.get("id_beneficiario")) return send(200, { data: [] });
        return send(200, { data: [{ id_boleto: fb.id, beneficiario: { id_beneficiario: fb.beneficiaryId }, dado_boleto: { codigo_carteira: fb.wallet, dados_individuais_boleto: [{ numero_nosso_numero: fb.ourNumber, situacao_geral_boleto: fb.status === "PAGO" ? "Paga" : fb.status === "BAIXADO" ? "Baixada" : "Em Aberto", codigo_barras: fb.barcode, numero_linha_digitavel: fb.line, data_vencimento: fb.dueDate, valor_titulo: String(fb.valueCents).padStart(17, "0") }] }, ...(fb.status === "PAGO" ? { pagamentos_cobranca: [{ valor_pago_total_cobranca: ((fb.paidCents ?? fb.valueCents) / 100).toFixed(2), data_inclusao_pagamento: new Date().toISOString().slice(0, 10) }] } : {}) }] });
      }
      if (req.method === "PATCH" && (m0 = path.match(/^\/cash\/v2\/boletos\/(\d+)\/baixa$/))) {
        const fb = [...boletos.values()].find((x) => x.id === m0![1]);
        if (!fb) return send(404, { mensagem: "boleto nao encontrado" });
        if (fb.status === "PAGO") return send(422, { mensagem: "boleto ja liquidado" });
        fb.status = "BAIXADO";
        const cob = cobs.get(fb.txid);
        if (cob) cob.status = "REMOVIDA_PELO_USUARIO_RECEBEDOR";
        return send(204, null);
      }
      if (!path.startsWith("/pix_recebimentos/v2/")) return send(404, { title: "Não encontrado" });
      const p = path.slice("/pix_recebimentos/v2".length);
      let m: RegExpMatchArray | null;
      if ((m = p.match(/^\/(cob|cobv)\/([A-Za-z0-9]+)$/))) {
        const kind = m[1] as "cob" | "cobv";
        const txid = m[2]!;
        if (req.method === "PUT") {
          const b = body as { valor?: { original?: string }; chave?: string; devedor?: unknown; calendario?: Record<string, unknown> };
          if (!b?.valor?.original || !/^\d+\.\d{2}$/.test(b.valor.original)) return send(400, { title: "Cobrança inválida", detail: "valor.original inválido", violacoes: [{ razao: "formato", propriedade: "valor.original" }] });
          if (kind === "cobv" && !b.devedor) return send(400, { title: "Cobrança inválida", detail: "devedor obrigatório" });
          if (cobs.has(txid)) return send(400, { title: "Cobrança já existe" });
          const criacao = new Date().toISOString();
          const cob: FakeCob = { txid, kind, status: "ATIVA", body: b as Record<string, unknown>, pix: [], criacao };
          cobs.set(txid, cob);
          return send(201, view(cob));
        }
        const cob = cobs.get(txid);
        if (!cob || cob.kind !== kind) return send(404, { title: "Cobrança não encontrada" });
        if (req.method === "GET") return send(200, view(cob));
        if (req.method === "PATCH") { cob.status = String((body as { status?: string })?.status ?? cob.status); return send(200, view(cob)); }
      }
      if ((m = p.match(/^\/(cob|cobv)\/([A-Za-z0-9]+)\/qrcode$/)) && req.method === "GET") {
        const cob = cobs.get(m[2]!);
        return cob ? send(200, { emv: emv(cob.txid), imagem_base64: "iVBORw0KGgo=" }) : send(404, { title: "Não encontrada" });
      }
      if ((m = p.match(/^\/pix\/([A-Za-z0-9]+)$/)) && req.method === "GET") {
        const pix = pixByE2e.get(m[1]!);
        return pix ? send(200, { ...pix, chave: "12345678000199" }) : send(404, { title: "Pix não encontrado" });
      }
      if ((m = p.match(/^\/webhook\/(.+)$/))) {
        const chave = decodeURIComponent(m[1]!);
        if (req.method === "PUT") {
          // o gateway do Itaú responde assim quando a validação do endereço passa de ~29 s
          if (state.webhookPut === "unavailable") return send(503, { title: "Service Unavailable", detail: "Serviço indisponível" });
          if (state.webhookPut !== "ok") {
            if (state.webhookPut === "timeout-but-saved") webhooks.set(chave, String((body as { webhookUrl?: string })?.webhookUrl));
            return send(504, { message: "Endpoint request timed out" });
          }
          webhooks.set(chave, String((body as { webhookUrl?: string })?.webhookUrl));
          return send(204, null);
        }
        if (req.method === "GET") return webhooks.has(chave) ? send(200, { webhookUrl: webhooks.get(chave), chave }) : send(404, { title: "Webhook não encontrado" });
      }
      return send(404, { title: "Não encontrado" });
    });
  });

  const emv = (txid: string) => `00020101021226870014br.gov.bcb.pix2565pix.itau.com.br/qr/v2/${txid}5204000053039865802BR5913ESCRITORIO6009SAO PAULO62070503***6304ABCD`;
  const view = (c: FakeCob) => ({
    txid: c.txid,
    status: c.status,
    revisao: 0,
    location: `pix.itau.com.br/qr/v2/${c.txid}`,
    calendario: { criacao: c.criacao, ...(c.body.calendario as object) },
    valor: c.body.valor,
    chave: c.body.chave,
    ...(state.omitCopiaECola ? {} : { pixCopiaECola: emv(c.txid) }),
    ...(c.pix.length ? { pix: c.pix } : {}),
  });

  /** Simula o cliente pagando: cria o Pix (E2E) na cobrança e devolve o corpo do webhook que o Itaú mandaria. */
  function pay(txid: string, valor?: string) {
    const cob = cobs.get(txid);
    if (!cob) throw new Error("cob inexistente");
    const e2e = `E60701190${Date.now()}${String(++n).padStart(6, "0")}`.slice(0, 32);
    const pix = { endToEndId: e2e, txid, valor: valor ?? String((cob.body.valor as { original: string }).original), horario: new Date().toISOString() };
    cob.pix.push(pix);
    cob.status = "CONCLUIDA";
    pixByE2e.set(e2e, pix);
    return { e2e, webhookBody: { pix: [pix] } };
  }

  /** Simula o cliente pagando o boleto pelo código de barras (sem Pix). */
  function payBoleto(ourNumber: string, cents?: number) {
    const fb = boletos.get(ourNumber);
    if (!fb) throw new Error("boleto inexistente");
    fb.status = "PAGO";
    fb.paidCents = cents ?? fb.valueCents;
    const cob = cobs.get(fb.txid);
    if (cob) cob.status = "REMOVIDA_PELO_PSP";
  }

  return {
    statement,
    statementCreds,
    boletos,
    bstate,
    payBoleto,
    ca: ca.cert,
    client: { cert: client.cert, key: client.key },
    stranger: { cert: stranger.cert, key: stranger.key },
    creds,
    cobs,
    webhooks,
    requests,
    state,
    pay,
    async start() {
      await new Promise<void>((r) => srv.listen(0, "127.0.0.1", r));
      const port = (srv.address() as AddressInfo).port;
      return { tokenUrl: `https://127.0.0.1:${port}/token`, apiUrl: `https://127.0.0.1:${port}/pix_recebimentos/v2`, bolecodeUrl: `https://127.0.0.1:${port}/bolecode/v2`, queryUrl: `https://127.0.0.1:${port}/consulta/v2`, cashUrl: `https://127.0.0.1:${port}/cash/v2`, statementUrl: `https://127.0.0.1:${port}/statement/v1` };
    },
    stop: () => new Promise<void>((r) => { srv.closeAllConnections?.(); srv.close(() => r()); }),
  };
}
