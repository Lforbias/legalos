import { deflateSync } from "node:zlib";
import { Client } from "pg";
import { expect, test } from "@playwright/test";
import { totpCode, totpStep } from "../../lib/security/totp";
import { inbound, startFakeWhatsapp, WA_TOKEN } from "../integration/fake-whatsapp";
import { completeWelcomeOnboarding, testDatabaseUrl } from "./support/welcome";

// Microfone simulado do Chrome (um bipe): grava de verdade, sem pedir permissão.
test.use({ permissions: ["microphone"], launchOptions: { args: ["--use-fake-ui-for-media-stream", "--use-fake-device-for-media-stream", "--autoplay-policy=no-user-gesture-required"] } });

const fake = startFakeWhatsapp();
test.beforeAll(async () => {
  await fake.start(3199);
});
test.afterAll(async () => {
  await fake.stop();
});

/** PNG sólido de w×h (para fingir a foto que o cliente mandou). */
function png(w: number, h: number, rgb: [number, number, number]): Buffer {
  const crcTable = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
  const crc = (b: Buffer) => { let c = 0xffffffff; for (const x of b) c = crcTable[(c ^ x) & 0xff]! ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
  const chunk = (type: string, data: Buffer) => { const len = Buffer.alloc(4); len.writeUInt32BE(data.length); const td = Buffer.concat([Buffer.from(type), data]); const c = Buffer.alloc(4); c.writeUInt32BE(crc(td)); return Buffer.concat([len, td, c]); };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 2;
  const rows = Buffer.concat(Array.from({ length: h }, () => Buffer.concat([Buffer.from([0]), Buffer.from(Array.from({ length: w }, () => rgb).flat())])));
  return Buffer.concat([Buffer.from("89504e470d0a1a0a", "hex"), chunk("IHDR", ihdr), chunk("IDAT", deflateSync(rows)), chunk("IEND", Buffer.alloc(0))]);
}

test("Chat: mensagem de voz gravada na plataforma, player estilo WhatsApp e visualizador de fotos", async ({ page, request }) => {
  const id = Math.random().toString(36).slice(2, 8);
  const pnid = `8${Date.now().toString().slice(-9)}`;
  const from = `55719${Date.now().toString().slice(-8)}`;
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/register");
  await page.getByLabel("Nome completo").fill(`Dona midia${id}`);
  await page.getByLabel("E-mail").fill(`dona-midia-${id}@example.test`);
  await page.getByLabel("Senha", { exact: true }).fill("SenhaForte123");
  await page.getByRole("button", { name: "Criar conta" }).click();
  await completeWelcomeOnboarding(page, `Banca midia ${id}`);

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

  // Cliente manda duas fotos.
  fake.addMedia(`img1${id}`, "image/png", png(60, 40, [200, 30, 30]));
  fake.addMedia(`img2${id}`, "image/png", png(40, 60, [30, 30, 200]));
  for (const [n, caption] of [["1", "Foto do RG"], ["2", "Foto do comprovante"]] as const) {
    const ev = inbound(pnid, { id: `wamid.MID${n}${id}`, from, name: "Ana Mídia", media: { type: "image", id: `img${n}${id}`, mime: "image/png", caption } });
    expect((await request.post("/api/whatsapp/webhook", { data: ev.body, headers: { "content-type": "application/json", "x-hub-signature-256": ev.signature } })).status()).toBe(200);
  }

  await page.goto("/atendimento");
  await page.getByTestId("wa-list").getByText("Ana Mídia").click();
  const images = page.getByTestId("wa-open-image");
  await expect(images).toHaveCount(2, { timeout: 15_000 });

  // Visualizador: abre na foto clicada, navega pelas setas e fecha no Esc.
  // (as duas fotos chegam juntas; a ordem entre elas pode variar)
  await page.getByTestId("wa-msg-in").filter({ hasText: "Foto do RG" }).getByTestId("wa-open-image").click();
  const viewer = page.getByTestId("wa-media-viewer");
  await expect(viewer).toBeVisible();
  await expect(viewer.getByText("Foto do RG")).toBeVisible();
  const rgFirst = await viewer.getByText(/1 de 2/).isVisible();
  await page.keyboard.press(rgFirst ? "ArrowRight" : "ArrowLeft");
  await expect(viewer.getByText("Foto do comprovante")).toBeVisible();
  await expect(viewer.getByText(rgFirst ? /2 de 2/ : /1 de 2/)).toBeVisible();
  await viewer.getByRole("button", { name: rgFirst ? "Anterior" : "Próxima" }).click();
  await expect(viewer.getByText("Foto do RG")).toBeVisible();
  await viewer.getByRole("button", { name: "Aumentar zoom" }).click();
  await expect(viewer.getByRole("button", { name: "Diminuir zoom" })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(viewer).toBeHidden();

  // Arquivar a foto como documento do cliente: sem cliente vinculado, avisa; com cliente, guarda e marca.
  const rgBubble = page.getByTestId("wa-msg-in").filter({ hasText: "Foto do RG" });
  await rgBubble.getByTestId("wa-archive").click();
  await expect(page.getByText(/vincule esta conversa a um cliente/)).toBeVisible();
  const chatUrl = page.url();
  await page.goto("/clientes/novo");
  await page.getByLabel("Nome completo").fill(`Ana Mídia ${id}`);
  await page.getByRole("button", { name: "Salvar cliente" }).click();
  await expect(page).toHaveURL(/\/clientes\/[0-9a-f-]{36}/);
  await page.goto(chatUrl);
  const found = page.getByRole("button", { name: `Ana Mídia ${id}`, exact: true });
  await expect(async () => {
    await page.getByLabel("Buscar cliente").fill(`Ana Mídia ${id}`);
    await page.getByRole("button", { name: "Buscar", exact: true }).click();
    await expect(found).toBeVisible({ timeout: 2_000 });
  }).toPass({ timeout: 20_000 });
  await found.click();
  await expect(page.getByLabel("Buscar cliente")).toBeHidden({ timeout: 10_000 });
  await rgBubble.getByTestId("wa-archive").click();
  await expect(page.getByText(`Arquivado nos documentos de Ana Mídia ${id}.`)).toBeVisible();
  await expect(rgBubble.getByTestId("wa-archived")).toBeVisible();
  await page.reload();
  await expect(rgBubble.getByTestId("wa-archived")).toBeVisible(); // continua marcado depois de recarregar
  await rgBubble.getByTestId("wa-archived").click();
  await expect(page.getByText(/whatsapp-foto-|Foto do RG|\.png/).first()).toBeVisible();
  await page.goto(chatUrl);

  // Grava e envia uma mensagem de voz.
  await page.getByTestId("wa-voice-start").click();
  const rec = page.getByTestId("wa-voice-recording");
  await expect(rec).toBeVisible();
  await expect(page.getByLabel("Mensagem", { exact: true })).toBeHidden();
  await expect(rec.getByText("0:02")).toBeVisible({ timeout: 8_000 });
  await rec.getByRole("button", { name: "Enviar mensagem de voz" }).click();
  await expect(rec).toBeHidden();
  const audio = page.getByTestId("wa-msg-out").getByTestId("wa-audio");
  await expect(audio).toBeVisible({ timeout: 15_000 });
  const sent = fake.requests.filter((r) => /\/messages$/.test(r.path) && r.body?.type === "audio").at(-1)!;
  expect(sent.body).toMatchObject({ to: from, type: "audio", audio: { voice: true } });

  // O arquivo guardado é Ogg/Opus de verdade, toca no Chrome e a rota atende faixa de bytes.
  const db = new Client({ connectionString: testDatabaseUrl() });
  await db.connect();
  const { rows } = await db.query<{ id: string; media_mime: string; media_name: string }>("SELECT m.id, m.media_mime, m.media_name FROM whatsapp_messages m JOIN whatsapp_conversations c ON c.id = m.conversation_id WHERE c.wa_id = $1 AND m.direction = 'OUT' AND m.type = 'audio' ORDER BY m.created_at DESC LIMIT 1", [from]);
  await db.end();
  expect(rows[0]).toMatchObject({ media_mime: "audio/ogg", media_name: "mensagem-de-voz.ogg" });
  const part = await page.request.get(`/api/whatsapp/media/${rows[0]!.id}`, { headers: { range: "bytes=0-3" } });
  expect(part.status()).toBe(206);
  expect((await part.body()).toString("latin1")).toBe("OggS");
  const seconds = await page.evaluate(async (url) => {
    const buf = await (await fetch(url)).arrayBuffer();
    const decoded = await new AudioContext().decodeAudioData(buf);
    return decoded.duration;
  }, `/api/whatsapp/media/${rows[0]!.id}`);
  expect(seconds).toBeGreaterThan(1.5);
  expect(seconds).toBeLessThan(10);

  // Player: duração, tocar, velocidade, pausar.
  await expect(audio.getByText(/^0:0[2-9]$/)).toBeVisible({ timeout: 10_000 });
  await audio.getByRole("button", { name: "Tocar áudio" }).click();
  await expect(audio.getByRole("button", { name: "Pausar áudio" })).toBeVisible();
  await audio.getByRole("button", { name: /^Velocidade 1x/ }).click();
  await expect(audio.getByRole("button", { name: /^Velocidade 1,5x/ })).toBeVisible();
  await audio.getByRole("button", { name: "Pausar áudio" }).click();
  await expect(audio.getByRole("button", { name: "Tocar áudio" })).toBeVisible();
  await page.screenshot({ path: "test-results/midia-whatsapp.png" });
});
