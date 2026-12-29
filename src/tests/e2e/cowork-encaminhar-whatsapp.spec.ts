import { deflateSync } from "node:zlib";
import { expect, test } from "@playwright/test";
import { totpCode, totpStep } from "../../lib/security/totp";
import { inbound, startFakeWhatsapp, WA_TOKEN } from "../integration/fake-whatsapp";
import { completeWelcomeOnboarding } from "./support/welcome";

const fake = startFakeWhatsapp();
test.beforeAll(async () => {
  await fake.start(3199);
});
test.afterAll(async () => {
  await fake.stop();
});

function png(w: number, h: number, rgb: [number, number, number]): Buffer {
  const crcTable = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
  const crc = (b: Buffer) => { let c = 0xffffffff; for (const x of b) c = crcTable[(c ^ x) & 0xff]! ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
  const chunk = (type: string, data: Buffer) => { const len = Buffer.alloc(4); len.writeUInt32BE(data.length); const td = Buffer.concat([Buffer.from(type), data]); const c = Buffer.alloc(4); c.writeUInt32BE(crc(td)); return Buffer.concat([len, td, c]); };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 2;
  const rows = Buffer.concat(Array.from({ length: h }, () => Buffer.concat([Buffer.from([0]), Buffer.from(Array.from({ length: w }, () => rgb).flat())])));
  return Buffer.concat([Buffer.from("89504e470d0a1a0a", "hex"), chunk("IHDR", ihdr), chunk("IDAT", deflateSync(rows)), chunk("IEND", Buffer.alloc(0))]);
}

test("Chat → Cowork: encaminha a foto do cliente e a conversa inteira para o Cowork", async ({ page, request }) => {
  const id = Math.random().toString(36).slice(2, 8);
  const pnid = `7${Date.now().toString().slice(-9)}`;
  const from = `55719${Date.now().toString().slice(-8)}`;
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/register");
  await page.getByLabel("Nome completo").fill(`Dona fwd${id}`);
  await page.getByLabel("E-mail").fill(`dona-fwd-${id}@example.test`);
  await page.getByLabel("Senha", { exact: true }).fill("SenhaForte123");
  await page.getByRole("button", { name: "Criar conta" }).click();
  await completeWelcomeOnboarding(page, `Banca fwd ${id}`);

  await page.goto("/conta");
  await page.getByRole("button", { name: "Ativar verificação em duas etapas" }).click();
  const secret = (await page.getByTestId("mfa-secret").textContent())!.trim();
  await page.getByLabel("Código de 6 dígitos").fill(totpCode(secret, totpStep()));
  await page.getByRole("button", { name: "Ativar", exact: true }).click();
  await page.getByRole("button", { name: "Já guardei os códigos" }).click();
  await page.goto("/atendimento/configuracoes?aba=conexao&abrir=meta");
  await page.getByLabel("ID do número de telefone (Meta)").fill(pnid);
  await page.getByLabel("Token de acesso permanente").fill(WA_TOKEN);
  await page.getByRole("button", { name: "Conectar número" }).click();
  await expect(page.getByText(/Conectado:/)).toBeVisible();

  fake.addMedia(`fwd${id}`, "image/png", png(60, 40, [30, 140, 60]));
  const ev = inbound(pnid, { id: `wamid.FWD${id}`, from, name: "Rita Encaminhada", media: { type: "image", id: `fwd${id}`, mime: "image/png", caption: "Comprovante de residência" } });
  expect((await request.post("/api/whatsapp/webhook", { data: ev.body, headers: { "content-type": "application/json", "x-hub-signature-256": ev.signature } })).status()).toBe(200);

  await page.goto("/atendimento");
  await page.getByTestId("wa-list").getByText("Rita Encaminhada").click();
  await expect(page.getByTestId("wa-open-image")).toHaveCount(1, { timeout: 15_000 });

  // A foto, com comentário, para o canal Geral.
  const box = page.getByTestId("fwd-cowork");
  await box.locator("summary").click();
  await box.getByLabel("O que encaminhar ao Cowork").selectOption({ label: "Cliente: [Imagem] Comprovante de residência" });
  await box.getByLabel("Conversa do Cowork").selectOption({ label: "#Geral" });
  await box.getByLabel("Comentário para o Cowork").fill("Conferir o endereço da Rita");
  await box.getByRole("button", { name: "Encaminhar ao Cowork" }).click();
  await expect(box.getByRole("status")).toContainText("Mensagem e arquivo encaminhados.");

  // A conversa inteira, sem comentário.
  await box.getByLabel("O que encaminhar ao Cowork").selectOption({ label: "A conversa inteira" });
  await box.getByRole("button", { name: "Encaminhar ao Cowork" }).click();
  await expect(box.getByRole("status")).toContainText("Conversa encaminhada.");

  // No Cowork: a citação, o anexo e o cartão que volta para a conversa.
  await box.getByRole("link", { name: "Abrir no Cowork" }).click();
  await expect(page).toHaveURL(/\/cowork\?c=/);
  await expect(page.getByText("Conferir o endereço da Rita")).toBeVisible({ timeout: 15_000 });
  await expect(page.getByText(/Mensagem do WhatsApp — Rita Encaminhada/)).toBeVisible();
  await expect(page.getByText("Conversa do WhatsApp com Rita Encaminhada")).toBeVisible();
  await expect(page.getByRole("link", { name: /Rita Encaminhada/ }).first()).toBeVisible();
  await page.screenshot({ path: "test-results/cowork-encaminhar.png" });
  await page.getByRole("link", { name: /Rita Encaminhada/ }).first().click();
  await expect(page).toHaveURL(/\/atendimento\?c=/);
  await expect(page.getByTestId("wa-open-image")).toHaveCount(1, { timeout: 15_000 });
});
