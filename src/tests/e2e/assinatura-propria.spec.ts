import { execFileSync } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { PDFDocument } from "pdf-lib";
import { expect, test } from "@playwright/test";
import { makeTestPfx } from "../fixtures/make-pfx";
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

function parseMail(to: string, raw: string): Mail {
  const [head = "", ...rest] = raw.split("\r\n\r\n");
  let body = rest.join("\r\n\r\n");
  if (/content-transfer-encoding:\s*quoted-printable/i.test(head)) {
    body = Buffer.from(body.replace(/=\r\n/g, "").replace(/=([0-9A-F]{2})/gi, (_, h: string) => String.fromCharCode(parseInt(h, 16))), "latin1").toString("utf8");
  } else if (/content-transfer-encoding:\s*base64/i.test(head)) body = Buffer.from(body.replace(/\s+/g, ""), "base64").toString("utf8");
  const subject = /^Subject:\s*(.*)$/im.exec(head)?.[1] ?? "";
  return { to, subject, text: body };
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
    // canal visível: E-mail marcado; WhatsApp aparece, mas desligado e explicado enquanto o WhatsApp do escritório não está conectado
    await expect(form.getByTestId("legalos-channel-email")).toHaveAttribute("aria-checked", "true");
    await expect(form.getByTestId("legalos-channel-whatsapp")).toBeDisabled();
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
    await expect(row.getByTestId("legalos-reissue-whatsapp")).toBeDisabled(); // signatário só com e-mail: sem celular para o WhatsApp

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

/** Foto de documento (PNG) renderizada de verdade: o servidor lê o texto com o tesseract. */
function renderImage(lines: string[]): Promise<Buffer> {
  return (async () => {
    const d = await PDFDocument.create();
    const page = d.addPage([700, 420]);
    lines.forEach((l, i) => page.drawText(l, { x: 40, y: 340 - i * 60, size: 30 }));
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "e2e-id-"));
    try {
      fs.writeFileSync(path.join(dir, "d.pdf"), await d.save());
      execFileSync("pdftoppm", ["-r", "150", "-png", "-singlefile", path.join(dir, "d.pdf"), path.join(dir, "out")]);
      return fs.readFileSync(path.join(dir, "out.png"));
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  })();
}
const haveOcr = (() => { try { execFileSync("tesseract", ["--version"], { stdio: "ignore" }); execFileSync("pdftoppm", ["-v"], { stdio: "ignore" }); return true; } catch { return false; } })();

test("Assinatura LegalOS com identidade: foto do documento + selfie → OCR → assina → advogado confere e aprova → só então conclui e sela", async ({ page, browser }) => {
  test.skip(!haveOcr, "precisa de tesseract e poppler no PATH");
  test.setTimeout(240_000); // inclui carregar os modelos de rosto (WebGL) na selfie ao vivo
  const sink = await startSmtpSink();
  try {
    const id = crypto.randomUUID().slice(0, 8);
    const clientName = `Maria Identidade ${id}`;
    const email = `maria-id-${id}@example.test`;
    const CPF = "529.982.247-25";
    await page.goto("/register");
    await page.getByLabel("Nome completo").fill("Pessoa Identidade");
    await page.getByLabel("E-mail").fill(`id-${id}@example.test`);
    await page.getByLabel("Senha", { exact: true }).fill("SenhaForte123");
    await page.getByRole("button", { name: "Criar conta", exact: true }).click();
    await completeWelcomeOnboarding(page, `Escritório Identidade ${id}`);
    await expect(page.getByRole("heading", { name: /Bom dia|Boa tarde|Boa noite/ })).toBeVisible();
    await page.goto("/clientes/novo");
    await page.getByLabel("Nome completo").fill(clientName);
    await page.getByRole("button", { name: "Salvar cliente" }).click();
    await expect(page.getByRole("heading", { name: clientName })).toBeVisible();
    const clientUrl = page.url();

    // ---- pedido que exige documento: sem CPF não cria; com CPF, cria
    await page.goto(`${clientUrl}?aba=documentos`);
    const panel = page.getByTestId("signatures-panel");
    await panel.getByTestId("legalos-send").locator("summary").first().click();
    const form = panel.getByTestId("legalos-form");
    await form.getByLabel("Nome do documento para assinar").fill(`Procuração com identidade ${id}`);
    await form.getByLabel("Enviar PDF novo").check();
    await form.getByLabel("Arquivo PDF (até 8 MB)").setInputFiles({ name: "procuracao.pdf", mimeType: "application/pdf", buffer: await pdfBuffer() });
    await form.getByLabel("E-mail", { exact: true }).fill(email);
    await form.getByTestId("legalos-require-identity").check();
    await expect(form.getByText(/só como indício/i)).toBeVisible();
    await form.getByTestId("legalos-submit").click();
    await expect(form.getByText(/informe o CPF/i)).toBeVisible();
    await form.getByLabel("CPF (obrigatório)").fill(CPF);
    await form.getByTestId("legalos-submit").click();
    await expect(form.getByText(/Pedido criado/)).toBeVisible();
    const row = page.getByTestId("signatures-panel").getByTestId("signature-row");
    await expect(row.getByTestId("legalos-signer-identity")).toContainText("não enviada");

    const linkMail = await waitMail(sink.mails, email, /\/assinar\//);
    const signUrl = /(https?:\/\/[^\s]+\/assinar\/[A-Za-z0-9_-]{43})/.exec(linkMail.text)![1]!;
    const signPath = new URL(signUrl).pathname;
    const guest = await browser.newContext({ baseURL: new URL(signUrl).origin, permissions: ["camera"] });
    try {
      const g = await guest.newPage();
      await g.goto(signUrl);
      await expect(g.getByTestId("identity-step")).toBeVisible();
      await expect(g.getByTestId("identity-step")).toContainText("OCR");
      await expect(g.getByTestId("sign-request-code")).toBeDisabled();

      // upload direto com arquivo disfarçado e arquivo grande demais: recusados antes de qualquer leitura
      const fake = await g.request.post(`${signPath}/identidade`, { multipart: { front: { name: "rg.jpg", mimeType: "image/jpeg", buffer: Buffer.from("<html><script>alert(1)</script></html>") }, selfie: { name: "s.jpg", mimeType: "image/jpeg", buffer: Buffer.from("GIF89a") }, accepted: "true" } });
      expect(fake.status()).toBe(422);
      expect((await fake.json()).error).toMatch(/JPEG ou PNG/);
      const big = await g.request.post(`${signPath}/identidade`, { multipart: { front: { name: "rg.png", mimeType: "image/png", buffer: Buffer.alloc(11 * 1024 * 1024, 1) }, accepted: "true" } });
      expect(big.status()).toBe(413);

      // sem arquivos: mensagem; com documento e selfie: recebido
      await g.getByTestId("identity-submit").click();
      await expect(g.getByText(/Escolha a foto da frente/)).toBeVisible();
      await g.getByLabel("Frente do RG ou CNH").setInputFiles({ name: "frente.png", mimeType: "image/png", buffer: await renderImage(["NOME", clientName.toUpperCase(), `CPF ${CPF}`]) });
      // selfie ao vivo: com a câmera de mentira do Chromium (sem rosto) o motor carrega, a câmera abre e a orientação pede o rosto
      await expect(g.getByTestId("identity-selfie")).toContainText(/selfie ao vivo/i);
      await g.getByTestId("face-start").click();
      await expect(g.getByTestId("face-message")).toContainText(/Não encontrei seu rosto/, { timeout: 90_000 });
      await expect(g.getByTestId("face-capture")).toHaveAttribute("data-phase", "guiding");
      await g.getByRole("button", { name: "Cancelar" }).click();
      await expect(g.getByTestId("face-capture")).toHaveAttribute("data-phase", "idle");
      // sem rosto não há selfie: o envio pede a selfie ao vivo ou uma foto
      await g.getByTestId("identity-submit").click();
      await expect(g.getByText(/Faça a selfie ao vivo ou escolha uma foto/)).toBeVisible();
      // alternativa: foto da galeria (sem prova de vida)
      await g.getByTestId("identity-use-gallery").click();
      await g.getByLabel("Foto do seu rosto").setInputFiles({ name: "selfie.png", mimeType: "image/png", buffer: await renderImage(["SELFIE", "DE TESTE"]) });
      await g.getByTestId("identity-submit").click();
      await expect(g.getByText(/Marque que leu o aviso/)).toBeVisible();
      await g.getByTestId("identity-accept").check();
      await g.getByTestId("identity-submit").click();
      await expect(g.getByTestId("identity-done")).toBeVisible({ timeout: 45_000 });
      await expect(g.locator("body")).not.toContainText("Conferido pela leitura automática"); // o signatário não vê o resultado do OCR

      // agora assina
      await g.getByLabel("Digite seu nome completo para assinar").fill(clientName);
      await g.getByTestId("sign-accept").check();
      const before = sink.mails.length;
      await g.getByTestId("sign-request-code").click();
      const codeMail = await waitMail(sink.mails, email, /: \d{6}\r?\n/, before);
      await g.getByLabel("Código de 6 números").fill(/: (\d{6})\r?\n/.exec(codeMail.text)![1]!);
      await g.getByTestId("sign-submit").click();
      await expect(g.getByTestId("assinar-done")).toBeVisible();
      await expect(g.getByTestId("assinar-page")).toHaveAttribute("data-state", "signed"); // ainda não "concluído"
      await expect(g.getByTestId("assinar-awaiting-review")).toBeVisible();
    } finally { await guest.close(); }

    // ---- advogado: a assinatura ainda não conta; confere e aprova
    await page.goto(`${clientUrl}?aba=documentos`);
    const r1 = page.getByTestId("signatures-panel").getByTestId("signature-row");
    await expect(r1).toHaveAttribute("data-status", "PENDING");
    await expect(r1.getByTestId("legalos-sealed-link")).toHaveCount(0);
    await r1.getByTestId("legalos-identity-toggle").click();
    const review = r1.getByTestId("legalos-identity-panel");
    await expect(review).toContainText("não confirma que o documento é verdadeiro");
    await expect(review.getByTestId("identity-ocr-label")).toHaveText("Conferido pela leitura automática");
    await expect(review.getByTestId("identity-face")).toHaveAttribute("data-liveness", "SKIPPED");
    await expect(review.getByTestId("identity-face")).toContainText(/só indício/);
    await expect(review.getByTestId("legalos-identity-check")).toHaveAttribute("data-decision", "PENDING");
    await review.getByTestId("identity-open-images").click();
    const imgs = review.locator("img");
    await expect(imgs).toHaveCount(2);
    await expect.poll(() => imgs.first().evaluate((el: HTMLImageElement) => el.naturalWidth)).toBeGreaterThan(400);
    const imgSrc = (await imgs.first().getAttribute("src"))!;
    // sem sessão, a imagem não abre
    const anon = await browser.newContext({ baseURL: new URL(page.url()).origin });
    try {
      const denied = await anon.request.get(imgSrc, { maxRedirects: 0 }); // sem sessão: o proxy manda para o login (ou a rota devolve 401); nunca a imagem
      expect([301, 302, 303, 307, 308, 401]).toContain(denied.status());
      expect(denied.headers()["content-type"] ?? "").not.toMatch(/^image\//);
    } finally { await anon.close(); }
    const imgRes = await page.request.get(imgSrc);
    expect(imgRes.status()).toBe(200);
    expect(imgRes.headers()["cache-control"]).toContain("no-store");
    expect(imgRes.headers()["content-type"]).toBe("image/jpeg");

    await review.getByTestId("identity-approve").click(); // sem marcar "conferi"
    await expect(review.getByText(/Confirme que conferiu/)).toBeVisible();
    await review.getByTestId("identity-confirm").check();
    await review.getByTestId("identity-approve").click();
    await expect(review.getByTestId("identity-decision")).toHaveText("Aprovada");
    await page.goto(`${clientUrl}?aba=documentos`);
    const r2 = page.getByTestId("signatures-panel").getByTestId("signature-row");
    await expect(r2).toHaveAttribute("data-status", "SIGNED");
    const sealedLink = r2.getByTestId("legalos-sealed-link");
    await expect(sealedLink).toBeVisible();
    const sealed = await (await page.request.get(`/api/documents/${(await sealedLink.getAttribute("href"))!.split("/").pop()}`)).body();
    expect(sealed.subarray(0, 5).toString()).toBe("%PDF-");
    expect((await PDFDocument.load(sealed)).getPageCount()).toBeGreaterThanOrEqual(2);
    await r2.getByTestId("legalos-trail-toggle").click();
    await expect(r2.getByTestId("legalos-trail")).toContainText("Identidade aprovada pelo escritório");
    await expect(r2.getByTestId("legalos-trail")).toContainText("Cadeia de hashes íntegra");

    // apagar as imagens a pedido: o resultado e a decisão continuam
    await r2.getByTestId("legalos-identity-toggle").click();
    await r2.getByTestId("identity-purge").click();
    await page.getByTestId("confirm-dialog").getByRole("button", { name: "Apagar imagens" }).click();
    await expect(r2.getByTestId("legalos-identity-panel")).toContainText("Imagens apagadas");
    expect((await page.request.get(imgSrc)).status()).toBe(409);
  } finally {
    await sink.close();
  }
});

test("Selo ICP-Brasil: o titular vê o card em Assinaturas, abre o envio do certificado A1 e, sem verificação em duas etapas, recebe o aviso do que falta", async ({ page }) => {
  const id = crypto.randomUUID().slice(0, 8);
  await page.goto("/register");
  await page.getByLabel("Nome completo").fill("Pessoa Selo");
  await page.getByLabel("E-mail").fill(`selo-${id}@example.test`);
  await page.getByLabel("Senha", { exact: true }).fill("SenhaForte123");
  await page.getByRole("button", { name: "Criar conta", exact: true }).click();
  await completeWelcomeOnboarding(page, `Escritório Selo ${id}`);
  await page.goto("/assinaturas");
  const card = page.getByTestId("seal-card");
  await expect(card).toBeVisible(); // com o módulo judicial retirado, o filtro geral de permissões escondia este card
  await expect(card.getByTestId("seal-no-cert")).toContainText("Envie o certificado do escritório abaixo");
  const up = card.getByTestId("seal-upload");
  await expect(up).toBeVisible();
  await up.getByLabel("Arquivo do certificado (.pfx ou .p12)").setInputFiles({ name: "a1.pfx", mimeType: "application/x-pkcs12", buffer: makeTestPfx({ password: "senha-a1", cn: "ESCRITORIO TESTE:12345678000199" }) });
  await up.getByLabel("Senha do certificado").fill("senha-a1");
  await up.getByTestId("seal-upload-submit").click();
  await expect(up).toContainText(/verificação em duas etapas/i);
});
