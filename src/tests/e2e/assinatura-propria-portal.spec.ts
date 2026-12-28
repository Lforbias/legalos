import net from "node:net";
import { PDFDocument } from "pdf-lib";
import { expect, test } from "@playwright/test";
import { completeWelcomeOnboarding } from "./support/welcome";

const SMTP_PORT = 3196;

type Mail = { to: string; subject: string; text: string };

/** Servidor SMTP mínimo que só guarda as mensagens: o teste nunca envia e-mail de verdade. */
function startSmtpSink(): Promise<{ mails: Mail[]; close: () => Promise<void> }> {
  const mails: Mail[] = [];
  const server = net.createServer((sock) => {
    sock.write("220 sink ESMTP\r\n");
    let buf = "";
    let data = false;
    let to = "";
    sock.on("data", (chunk) => {
      buf += chunk.toString("latin1");
      for (;;) {
        if (data) {
          const end = buf.indexOf("\r\n.\r\n");
          if (end < 0) return;
          mails.push(parseMail(to, buf.slice(0, end)));
          buf = buf.slice(end + 5);
          data = false;
          sock.write("250 ok\r\n");
          continue;
        }
        const nl = buf.indexOf("\r\n");
        if (nl < 0) return;
        const line = buf.slice(0, nl);
        buf = buf.slice(nl + 2);
        const cmd = line.slice(0, 4).toUpperCase();
        if (cmd === "EHLO") sock.write("250-sink\r\n250 8BITMIME\r\n");
        else if (cmd === "HELO") sock.write("250 sink\r\n");
        else if (cmd === "RCPT") { to = /<([^>]+)>/.exec(line)?.[1] ?? ""; sock.write("250 ok\r\n"); }
        else if (cmd === "DATA") { data = true; sock.write("354 go\r\n"); }
        else if (cmd === "QUIT") { sock.write("221 bye\r\n"); sock.end(); return; }
        else sock.write("250 ok\r\n");
      }
    });
    sock.on("error", () => undefined);
  });
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(SMTP_PORT, "127.0.0.1", () => resolve({ mails, close: () => new Promise<void>((r) => server.close(() => r())) }));
  });
}

function decodeBody(head: string, body: string): string {
  if (/content-transfer-encoding:\s*quoted-printable/i.test(head)) return Buffer.from(body.replace(/=\r\n/g, "").replace(/=([0-9A-F]{2})/gi, (_, h: string) => String.fromCharCode(parseInt(h, 16))), "latin1").toString("utf8");
  if (/content-transfer-encoding:\s*base64/i.test(head)) return Buffer.from(body.replace(/\s+/g, ""), "base64").toString("utf8");
  return body;
}

/** Texto puro da mensagem: em e-mails multipart (texto + HTML e anexos) vale só a parte text/plain. */
function plainText(raw: string): string {
  const [head = "", ...rest] = raw.split("\r\n\r\n");
  const body = rest.join("\r\n\r\n");
  const boundary = /content-type:\s*multipart\/[^\r\n]*(?:\r\n\s+[^\r\n]*)*?boundary="?([^";\r\n]+)"?/i.exec(head)?.[1];
  if (boundary) return body.split(`--${boundary}`).slice(1, -1).map((part) => plainText(part.replace(/^\r\n/, ""))).join("");
  if (/content-type:\s*(?!text\/plain)\S/i.test(head)) return "";
  return decodeBody(head, body);
}

function parseMail(to: string, raw: string): Mail {
  const head = raw.split("\r\n\r\n")[0] ?? "";
  const subject = /^Subject:\s*(.*)$/im.exec(head)?.[1] ?? "";
  return { to, subject, text: plainText(raw) };
}

const waitMail = async (mails: Mail[], to: string, re: RegExp, after = 0): Promise<Mail> => {
  await expect.poll(() => mails.slice(after).filter((m) => m.to === to && re.test(m.text)).length, { timeout: 15_000 }).toBeGreaterThan(0);
  return mails.slice(after).filter((m) => m.to === to && re.test(m.text)).at(-1)!;
};

async function pdfBuffer(): Promise<Buffer> {
  const d = await PDFDocument.create();
  d.addPage([400, 400]).drawText("Procuração ad judicia — documento de teste");
  return Buffer.from(await d.save());
}

test("Assinatura LegalOS: criar → abrir o link → código → assinar → PDF selado em Documentos → verificar", async ({ page, browser }) => {
  const sink = await startSmtpSink();
  try {
    const id = crypto.randomUUID().slice(0, 8);
    const clientName = `Maria Assinante ${id}`;
    const email = `maria-${id}@example.test`;
    await page.goto("/register");
    await page.getByLabel("Nome completo").fill("Pessoa Assinatura");
    await page.getByLabel("E-mail").fill(`as-${id}@example.test`);
    await page.getByLabel("Senha", { exact: true }).fill("SenhaForte123");
    await page.getByRole("button", { name: "Criar conta", exact: true }).click();
    await completeWelcomeOnboarding(page, `Escritório Assinatura ${id}`);
    await expect(page.getByRole("heading", { name: /Bom dia|Boa tarde|Boa noite/ })).toBeVisible();

    await page.goto("/clientes/novo");
    await page.getByLabel("Nome completo").fill(clientName);
    await page.getByRole("button", { name: "Salvar cliente" }).click();
    await expect(page.getByRole("heading", { name: clientName })).toBeVisible();
    const clientUrl = page.url();

    // ---- advogado cria o pedido a partir de um PDF novo (guardado em Documentos)
    await page.goto(`${clientUrl}?aba=documentos`);
    const panel = page.getByTestId("signatures-panel");
    await panel.getByTestId("legalos-send").locator("summary").first().click();
    const form = panel.getByTestId("legalos-form");
    await form.getByLabel("Nome do documento para assinar").fill(`Procuração LegalOS ${id}`);
    await form.getByLabel("Enviar PDF novo").check();
    await form.getByLabel("Arquivo PDF (até 8 MB)").setInputFiles({ name: "procuracao.pdf", mimeType: "application/pdf", buffer: await pdfBuffer() });
    await form.getByLabel("E-mail", { exact: true }).fill(email);
    await form.getByTestId("legalos-submit").click();
    await expect(form.getByText(/Pedido criado/)).toBeVisible();
    const row = panel.getByTestId("signature-row");
    await expect(row).toHaveCount(1);
    await expect(row).toHaveAttribute("data-status", "PENDING");
    await expect(row.getByTestId("legalos-extras")).toContainText("Assinatura LegalOS");

    // ---- o link chegou por e-mail (sorvedouro); o signatário abre sem login
    const linkMail = await waitMail(sink.mails, email, /\/assinar\//);
    const signUrl = /(https?:\/\/[^\s]+\/assinar\/[A-Za-z0-9_-]{43})/.exec(linkMail.text)![1]!;
    expect(linkMail.text).not.toMatch(/\d{6}\r?\n/); // o código só vai em outra mensagem
    const guest = await browser.newContext({ baseURL: new URL(signUrl).origin });
    try {
      const g = await guest.newPage();
      const res = await g.goto(signUrl);
      expect(res!.status()).toBe(200);
      expect(res!.headers()["cache-control"]).toContain("no-store");
      expect(res!.headers()["x-robots-tag"]).toContain("noindex");
      await expect(g.getByTestId("sign-title")).toHaveText(`Procuração LegalOS ${id}`);
      const pdfRes = await g.request.get(`${new URL(signUrl).pathname}/documento`);
      expect(pdfRes.status()).toBe(200);
      expect(pdfRes.headers()["content-type"]).toBe("application/pdf");
      expect(pdfRes.headers()["cache-control"]).toContain("no-store");
      expect((await pdfRes.body()).subarray(0, 5).toString()).toBe("%PDF-");
      await expect(g.getByTestId("sign-pdf")).toBeVisible();

      // sem aceite não pede código; com aceite, o código chega por e-mail
      await g.getByLabel("Digite seu nome completo para assinar").fill(clientName);
      await g.getByTestId("sign-request-code").click();
      await expect(g.getByText(/Marque a ciência/)).toBeVisible();
      await g.getByTestId("sign-accept").check();
      const before = sink.mails.length;
      await g.getByTestId("sign-request-code").click();
      const codeMail = await waitMail(sink.mails, email, /: \d{6}\r?\n/, before);
      const code = /: (\d{6})\r?\n/.exec(codeMail.text)![1]!;

      // código errado é recusado; o certo assina
      await g.getByLabel("Código de 6 números").fill(code === "000000" ? "111111" : "000000");
      await g.getByTestId("sign-submit").click();
      await expect(g.getByText(/Código incorreto/)).toBeVisible();
      await g.getByLabel("Código de 6 números").fill(code);
      await g.getByTestId("sign-submit").click();
      await expect(g.getByTestId("assinar-done")).toBeVisible();
      await expect(g.getByTestId("assinar-page")).toHaveAttribute("data-state", "completed");

      // o mesmo link não serve mais
      await g.goto(signUrl);
      await expect(g.getByTestId("assinar-page")).toHaveAttribute("data-state", "completed");
      expect((await g.request.get(`${new URL(signUrl).pathname}/documento`)).status()).toBe(200); // só leitura; assinar de novo é impossível
      await g.goto(`${new URL(signUrl).origin}/assinar/${"x".repeat(43)}`);
      await expect(g.getByTestId("assinar-message")).toContainText("Link inválido");
    } finally {
      await guest.close();
    }

    // ---- advogado vê assinado e o PDF selado em Documentos
    await page.goto(`${clientUrl}?aba=documentos`);
    const done = page.getByTestId("signatures-panel").getByTestId("signature-row");
    await expect(done).toHaveAttribute("data-status", "SIGNED");
    const sealedLink = done.getByTestId("legalos-sealed-link");
    await expect(sealedLink).toBeVisible();
    await done.getByTestId("legalos-trail-toggle").click();
    await expect(done.getByTestId("legalos-trail")).toContainText("Cadeia de hashes íntegra");
    await expect(done.getByTestId("legalos-trail")).toContainText("Código verificado");
    const docHref = (await sealedLink.getAttribute("href"))!;
    const docId = docHref.split("/").pop()!;
    const file = await page.request.get(`/api/documents/${docId}`);
    expect(file.status()).toBe(200);
    const sealed = await file.body();
    expect(sealed.subarray(0, 5).toString()).toBe("%PDF-");
    expect((await PDFDocument.load(sealed)).getPageCount()).toBe(2); // original + certificado

    // ---- página pública de verificação confere o hash do arquivo
    const verifyHref = (await done.getByRole("link", { name: "Página de verificação" }).getAttribute("href"))!;
    const anon = await browser.newContext({ baseURL: new URL(signUrl).origin });
    try {
      const v = await anon.newPage();
      await v.goto(verifyHref);
      await expect(v.getByTestId("verify-title")).toHaveText(`Procuração LegalOS ${id}`);
      await expect(v.getByTestId("verify-status")).toHaveText("Assinado por todos");
      await expect(v.getByTestId("verify-chain")).toContainText("Íntegra");
      await expect(v.getByTestId("verify-signer")).toContainText(clientName);
      await expect(v.locator("body")).not.toContainText(email);
      await v.getByTestId("verify-input").setInputFiles({ name: "final.pdf", mimeType: "application/pdf", buffer: sealed });
      await expect(v.getByTestId("verify-result")).toHaveAttribute("data-match", "final");
      await v.getByTestId("verify-input").setInputFiles({ name: "adulterado.pdf", mimeType: "application/pdf", buffer: Buffer.concat([sealed, Buffer.from("\n%adulterado")]) });
      await expect(v.getByTestId("verify-result")).toHaveAttribute("data-match", "none");
    } finally {
      await anon.close();
    }

    await page.goto("/assinaturas?status=signed");
    await expect(page.getByTestId("sig-count-signed")).toHaveText("1");
  } finally {
    await sink.close();
  }
});

test("Assinatura LegalOS no portal do cliente: Para assinar → assinar → Assinados (PDF selado, verificação) e aviso ao concluir", async ({ page, browser }) => {
  const sink = await startSmtpSink();
  try {
    const id = crypto.randomUUID().slice(0, 8);
    const clientName = `Cliente Portal ${id}`;
    const email = `cliente-portal-${id}@example.test`;
    await page.goto("/register");
    await page.getByLabel("Nome completo").fill("Pessoa Portal");
    await page.getByLabel("E-mail").fill(`pp-${id}@example.test`);
    await page.getByLabel("Senha", { exact: true }).fill("SenhaForte123");
    await page.getByRole("button", { name: "Criar conta", exact: true }).click();
    await completeWelcomeOnboarding(page, `Escritório Portal ${id}`);
    await expect(page.getByRole("heading", { name: /Bom dia|Boa tarde|Boa noite/ })).toBeVisible();

    await page.goto("/clientes/novo");
    await page.getByLabel("Nome completo").fill(clientName);
    await page.getByLabel("E-mail").fill(email);
    await page.getByRole("button", { name: "Salvar cliente" }).click();
    await expect(page.getByRole("heading", { name: clientName })).toBeVisible();
    const clientUrl = page.url();

    // convite ao portal (o e-mail sai pelo sorvedouro)
    await page.goto(`${clientUrl}?aba=portal`);
    await page.getByLabel("Convidar por e-mail").fill(email);
    await page.getByRole("button", { name: "Enviar convite" }).click();
    const invite = await waitMail(sink.mails, email, /accept-invite\?token=/);
    const inviteUrl = /(https?:\/\/[^\s]+\/accept-invite\?token=[A-Za-z0-9_-]+)/.exec(invite.text)![1]!;

    // pedido com a opção de compartilhar o PDF selado com o portal
    await page.goto(`${clientUrl}?aba=documentos`);
    const panel = page.getByTestId("signatures-panel");
    await panel.getByTestId("legalos-send").locator("summary").first().click();
    const form = panel.getByTestId("legalos-form");
    await form.getByLabel("Nome do documento para assinar").fill(`Contrato Portal ${id}`);
    await form.getByLabel("Enviar PDF novo").check();
    await form.getByLabel("Arquivo PDF (até 8 MB)").setInputFiles({ name: "contrato.pdf", mimeType: "application/pdf", buffer: await pdfBuffer() });
    await form.getByLabel("E-mail", { exact: true }).fill(email);
    await form.getByTestId("legalos-share-portal").check();
    await form.getByTestId("legalos-submit").click();
    await expect(form.getByText(/Pedido criado/)).toBeVisible();

    const origin = new URL(inviteUrl).origin;
    const cctx = await browser.newContext({ baseURL: origin });
    try {
      const cp = await cctx.newPage();
      await cp.goto(inviteUrl);
      await cp.getByRole("link", { name: "Criar conta para aceitar" }).click();
      await cp.getByLabel("Nome completo").fill(clientName);
      await cp.getByLabel("Senha", { exact: true }).fill("SenhaForte123");
      await cp.getByRole("button", { name: "Criar conta" }).click();
      await expect(cp.getByRole("heading", { name: "Seus processos e documentos" })).toBeVisible();

      // lista "Para assinar": sem token em nenhum lugar da página
      const toSign = cp.getByTestId("portal-to-sign");
      await expect(toSign).toContainText(`Contrato Portal ${id}`);
      expect(await cp.content()).not.toMatch(/\/assinar\/[A-Za-z0-9_-]{43}/);
      await expect(cp.getByTestId("portal-signed")).toHaveCount(0);

      // clique leva à página pública de assinatura com link novo
      const before = sink.mails.length;
      await toSign.getByTestId("portal-sign-button").click();
      await expect(cp).toHaveURL(/\/assinar\/[A-Za-z0-9_-]{43}/);
      await cp.getByLabel("Digite seu nome completo para assinar").fill(clientName);
      await cp.getByTestId("sign-accept").check();
      await cp.getByTestId("sign-request-code").click();
      const codeMail = await waitMail(sink.mails, email, /: \d{6}\r?\n/, before);
      await cp.getByLabel("Código de 6 números").fill(/: (\d{6})\r?\n/.exec(codeMail.text)![1]!);
      await cp.getByTestId("sign-submit").click();
      await expect(cp.getByTestId("assinar-done")).toBeVisible();

      // aviso de conclusão ao cliente: portal + verificação, sem token de assinatura
      await waitMail(sink.mails, email, /foi assinado por todos/);
      // um e-mail só (o aviso do portal): o envio automático da cópia vem desligado
      const done = sink.mails.filter((m) => m.to.includes(email) && /foi assinado por todos/.test(m.text));
      expect(done).toHaveLength(1);
      expect(done[0]!.text).toContain("/portal");
      expect(done[0]!.text).not.toMatch(/\/assinar\/[A-Za-z0-9_-]{43}/);

      // lista "Assinados": download do PDF selado (no-store) e link de verificação
      await cp.goto("/portal");
      await expect(cp.getByTestId("portal-to-sign")).toHaveCount(0);
      const signed = cp.getByTestId("portal-signed");
      await expect(signed).toContainText(`Contrato Portal ${id}`);
      const href = (await signed.getByRole("link", { name: /Baixar PDF assinado/ }).getAttribute("href"))!;
      const res = await cp.request.get(href);
      expect(res.status()).toBe(200);
      expect(res.headers()["cache-control"]).toContain("no-store");
      expect(res.headers()["content-disposition"]).toContain("attachment");
      expect((await PDFDocument.load(await res.body())).getPageCount()).toBe(2);
      await expect(signed.getByRole("link", { name: "Verificar autenticidade" })).toHaveAttribute("href", /\/verificar\/[0-9a-f-]{36}/);

      // sem sessão, o download do portal é negado
      const anon = await browser.newContext({ baseURL: origin });
      try { const denied = await anon.request.get(href, { maxRedirects: 0 }); expect([302, 303, 307, 308, 401]).toContain(denied.status()); expect(await denied.text()).not.toContain("%PDF-"); } finally { await anon.close(); }
    } finally {
      await cctx.close();
    }
  } finally {
    await sink.close();
  }
});
