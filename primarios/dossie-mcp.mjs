// Servidor MCP (stdio) do dossiê. Uso: node primarios/dossie-mcp.mjs
// Variáveis: GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET, DOSSIE_PASTA_ID e o login do Drive feito na tela dos Primários.
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { criarDossie, FERRAMENTAS } from "./dossie.mjs";

const DIR = path.dirname(fileURLToPath(import.meta.url));
const E = { ...process.env };
const env = path.join(DIR, ".env.local");
if (existsSync(env)) {
  for (const linha of readFileSync(env, "utf8").split("\n")) {
    const m = /^\s*([A-Z0-9_]+)\s*=\s*(.*)$/.exec(linha);
    if (m && E[m[1]] === undefined) E[m[1]] = m[2].trim().replace(/^(["'])(.*)\1$/, "$2");
  }
}
const tokens = [E.DOSSIE_TOKEN_FILE, path.join(DIR, "..", "core-prototipo", ".google-token.json"), path.join(DIR, ".google-token.json")];
const dossie = criarDossie({
  clientId: E.GOOGLE_CLIENT_ID, clientSecret: E.GOOGLE_CLIENT_SECRET, pasta: E.DOSSIE_PASTA_ID,
  gApi: E.GOOGLE_API_BASE, gToken: E.GOOGLE_TOKEN_URL,
  refreshToken: () => {
    const arquivo = tokens.find((t) => t && existsSync(t));
    if (!arquivo) throw new Error("O Drive ainda não foi conectado. Conecte na tela dos Primários.");
    return JSON.parse(readFileSync(arquivo, "utf8")).refresh_token;
  },
});

const enviar = (msg) => process.stdout.write(`${JSON.stringify({ jsonrpc: "2.0", ...msg })}\n`);

createInterface({ input: process.stdin }).on("line", async (linha) => {
  let m;
  try { m = JSON.parse(linha); } catch { return enviar({ id: null, error: { code: -32700, message: "JSON inválido" } }); }
  if (m.id === undefined) return; // notificação não tem resposta
  if (m.method === "initialize") return enviar({ id: m.id, result: { protocolVersion: m.params?.protocolVersion || "2025-06-18", capabilities: { tools: {} }, serverInfo: { name: "legalos-dossie", version: "1.0.0" } } });
  if (m.method === "ping") return enviar({ id: m.id, result: {} });
  if (m.method === "tools/list") return enviar({ id: m.id, result: { tools: FERRAMENTAS.map((f) => ({ ...f, annotations: { readOnlyHint: true } })) } });
  if (m.method === "tools/call") {
    try {
      const texto = await dossie.chamar(m.params?.name, m.params?.arguments);
      return enviar({ id: m.id, result: { content: [{ type: "text", text: texto }] } });
    } catch (e) {
      return enviar({ id: m.id, result: { content: [{ type: "text", text: e.message }], isError: true } });
    }
  }
  enviar({ id: m.id, error: { code: -32601, message: "método desconhecido" } });
});
