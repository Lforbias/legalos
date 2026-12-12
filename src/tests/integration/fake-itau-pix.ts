import https from "node:https";
import type { AddressInfo } from "node:net";
import type { TLSSocket } from "node:tls";
import forge from "node-forge";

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
  const state = { down: false, tokenCount: 0, omitCopiaECola: false, webhookPut: "ok" as "ok" | "timeout" | "timeout-but-saved" | "unavailable" };
  let n = 0;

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
      const send = (status: number, json: unknown) => { res.writeHead(status, { "content-type": "application/json" }); res.end(JSON.stringify(json)); };
      if (state.down) return send(503, { title: "Serviço indisponível", detail: "tente mais tarde" });

      if (req.method === "POST" && path === "/token") {
        const f = body as Record<string, string>;
        if (f.grant_type !== "client_credentials" || f.client_id !== creds.clientId || f.client_secret !== creds.clientSecret) return send(401, { error: "invalid_client", error_description: "Credenciais inválidas" });
        state.tokenCount++;
        return send(200, { access_token: `tok-${state.tokenCount}`, token_type: "Bearer", expires_in: 300 });
      }
      if (!path.startsWith("/pix_recebimentos/v2/")) return send(404, { title: "Não encontrado" });
      if (!/^Bearer tok-\d+$/.test(req.headers.authorization ?? "")) return send(401, { title: "Não autorizado", detail: "token inválido" });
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

  return {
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
      return { tokenUrl: `https://127.0.0.1:${port}/token`, apiUrl: `https://127.0.0.1:${port}/pix_recebimentos/v2` };
    },
    stop: () => new Promise<void>((r) => { srv.closeAllConnections?.(); srv.close(() => r()); }),
  };
}
