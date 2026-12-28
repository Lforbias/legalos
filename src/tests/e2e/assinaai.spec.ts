import { createHmac } from "node:crypto";
import http from "node:http";
import { expect, test } from "@playwright/test";
import { completeWelcomeOnboarding } from "./support/welcome";

const KEY = "sk_live_E2EKEY123456";
const SECRET = "segredo-e2e-assinaai";
const FAKE_PORT = 3197;
const ENV_ID = "a1b2c3d4e5f60718293a4b5c";

test("Assina AI: conectar, enviar o PDF, receber o aviso de assinatura e abrir o PDF assinado", async ({ page, request }) => {
  const seen: { method: string; path: string; body: string }[] = [];
  let webhookUrl = "";
  const fake = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => {
      const body = Buffer.concat(chunks).toString("utf8");
      const path = (req.url ?? "").replace(/^\/api/, "");
      seen.push({ method: req.method ?? "", path, body });
      const json = (code: number, d?: unknown) => { res.writeHead(code, { "Content-Type": "application/json" }); res.end(d === undefined ? "" : JSON.stringify(d)); };
      if (path === "/arquivo/assinado.pdf") { res.writeHead(200, { "Content-Type": "application/pdf" }); return res.end("%PDF-1.4 assinado"); } // link pré-assinado: não pede chave
      if (req.headers.authorization !== `Bearer ${KEY}`) return json(401, { code: "INVALID_API_KEY", message: "x" });
      if (path === "/v1/account") return json(200, { planName: "Profissional", documentsAvailable: 5 });
      if (path === "/v1/webhooks" && req.method === "POST") { webhookUrl = JSON.parse(body).url; return json(201, { id: "wh0123456789abcdef0123456", secret: SECRET }); }
      if (path === "/v1/envelopes" && req.method === "POST") return json(201, { id: ENV_ID, status: "SENT_FOR_SIGNATURE", signatures: [{ recipient: { id: "11111111-2222-4333-8444-555555555555", status: "PENDING" } }] });
      if (path === `/v1/envelopes/${ENV_ID}/download`) return json(200, [{ signed: true, url: `http://127.0.0.1:${FAKE_PORT}/arquivo/assinado.pdf` }]);
      return json(404, { code: "NOT_FOUND", message: "x" });
    });
  });
  await new Promise<void>((r) => fake.listen(FAKE_PORT, "127.0.0.1", r));
  try {
    const id = crypto.randomUUID().slice(0, 8);
    await page.goto("/register");
    await page.getByLabel("Nome completo").fill("Pessoa Assina AI");
    await page.getByLabel("E-mail").fill(`aa-${id}@example.test`);
    await page.getByLabel("Senha", { exact: true }).fill("SenhaForte123");
    await page.getByRole("button", { name: "Criar conta", exact: true }).click();
    await completeWelcomeOnboarding(page, `Escritório AA ${id}`);
    await expect(page.getByRole("heading", { name: /Bom dia|Boa tarde|Boa noite/ })).toBeVisible();

    await page.goto("/clientes/novo");
    await page.getByLabel("Nome completo").fill(`Maria AA ${id}`);
    await page.getByRole("button", { name: "Salvar cliente" }).click();
    await expect(page.getByRole("heading", { name: `Maria AA ${id}` })).toBeVisible();
    const clientUrl = page.url();

    // sem conta conectada, não aparece o envio pelo Assina AI
    await page.goto(`${clientUrl}?aba=documentos`);
    await expect(page.getByTestId("signatures-panel")).toBeVisible();
    await expect(page.getByTestId("assinaai-send")).toHaveCount(0);

    // chave errada é recusada; a certa conecta e cadastra o webhook
    await page.goto("/assinaturas");
    const connect = page.getByTestId("assinaai-connect");
    await expect(connect.getByText("Não conectado")).toBeVisible();
    await connect.getByLabel("Chave de API do Assina AI").fill("sk_live_CHAVEERRADA99");
    await connect.getByRole("button", { name: "Conectar" }).click();
    await expect(page.getByText(/recusada ou revogada/)).toBeVisible();
    await connect.getByLabel("Chave de API do Assina AI").fill(KEY);
    await connect.getByRole("button", { name: "Conectar" }).click();
    await expect(connect.getByText("Conectado", { exact: true })).toBeVisible();
    await expect(connect.getByText(/plano Profissional/)).toBeVisible();
    await expect(connect.getByText(/aviso automático ligado/)).toBeVisible();
    expect(webhookUrl).toMatch(/\/api\/webhooks\/assinaai\/[a-f0-9]{48}$/);

    // envia o PDF pela pasta do cliente
    await page.goto(`${clientUrl}?aba=documentos`);
    const panel = page.getByTestId("signatures-panel");
    await panel.getByTestId("assinaai-send").locator("summary").click();
    const form = panel.getByTestId("assinaai-send-form");
    await form.getByLabel("PDF para assinar (até 8 MB)").setInputFiles({ name: "procuracao.pdf", mimeType: "application/pdf", buffer: Buffer.from("%PDF-1.4\n1 0 obj<<>>endobj\n%%EOF") });
    await form.getByLabel("Nome do documento").fill(`Procuração AA ${id}`);
    await form.getByLabel("E-mail de quem vai assinar").fill("maria@example.test");
    await form.getByRole("button", { name: "Enviar para assinatura pelo Assina AI" }).click();
    await expect(form.getByText(/Enviado pelo Assina AI/)).toBeVisible();
    const row = panel.getByTestId("signature-row");
    await expect(row).toHaveCount(1);
    await expect(row).toHaveAttribute("data-status", "PENDING");
    await expect(row.getByText("Enviado pelo Assina AI")).toBeVisible();
    expect(seen.some((s) => s.method === "POST" && s.path === "/v1/envelopes" && s.body.includes(`Procuração AA ${id}`))).toBe(true);

    // aviso do Assina AI: assinatura inválida é recusada; a válida conclui o pedido
    const payload = Buffer.from(JSON.stringify({ eventType: "DOCUMENT_COMPLETED", envelopeId: ENV_ID, status: "COMPLETED", signatures: [{ recipient: { status: "SIGNED" } }] }));
    const bad = await request.post(webhookUrl.replace(/^https?:\/\/[^/]+/, ""), { data: payload, headers: { "Content-Type": "application/json", "X-Webhook-Signature": "AAAA" } });
    expect(bad.status(), await bad.text()).toBe(401);
    const good = await request.post(webhookUrl.replace(/^https?:\/\/[^/]+/, ""), { data: payload, headers: { "Content-Type": "application/json", "X-Webhook-Signature": createHmac("sha256", SECRET).update(payload).digest("base64") } });
    expect(good.status()).toBe(200);

    await page.reload();
    await expect(panel.getByTestId("signature-row")).toHaveAttribute("data-status", "SIGNED");
    const pdf = panel.getByTestId("signed-pdf-link");
    await expect(pdf).toBeVisible();
    const res = await page.request.get((await pdf.getAttribute("href"))!);
    expect(res.status()).toBe(200);
    expect((await res.body()).toString()).toContain("%PDF-1.4 assinado");

    await page.goto("/assinaturas?status=signed");
    await expect(page.getByTestId("sig-count-signed")).toHaveText("1");

    // o webhook baixou o PDF assinado e guardou na pasta do cliente (Documentos), sem duplicar na reentrega
    const again = await request.post(webhookUrl.replace(/^https?:\/\/[^/]+/, ""), { data: payload, headers: { "Content-Type": "application/json", "X-Webhook-Signature": createHmac("sha256", SECRET).update(payload).digest("base64") } });
    expect(again.status()).toBe(200);
    expect(seen.filter((s) => s.path === "/arquivo/assinado.pdf").length).toBeGreaterThanOrEqual(1);
    await page.goto(`${clientUrl}?aba=documentos`);
    await expect(panel.getByTestId("signed-saved")).toBeVisible();
    await expect(panel.getByTestId("save-signed")).toHaveCount(0);
    // pelo link do documento: o mesmo nome também aparece como opção na lista "PDF para assinar"
    await expect(page.getByRole("link", { name: `Procuração AA ${id} — assinado.pdf`, exact: true })).toHaveCount(1);
  } finally {
    await new Promise((r) => fake.close(r));
  }
});
